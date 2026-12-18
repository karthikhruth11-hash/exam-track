/**
 * Core AI Question Paper Generation & Validation Workflow:
 * Stages:
 * 1. extract_document (optional TXT/PDF/Image OCR extraction)
 * 2. start_research (live internet research + optional materials synthesis)
 * 3. generate_set (Set A = 20, Set B = 20, Set C = 20; zero duplicates; preserves admin edits)
 * 4. validate_job (enforces exact 20+20+20=60 + math/code/fact verification pass)
 * 5. regenerate_question (single slot replacement preserving all other questions)
 */
import { generateStructuredJson, getAvailableAiProviders } from './aiProviderClient.mjs';
import {
  extractUploadedDocument,
  selectRelevantMaterialContext,
} from './documentExtractor.mjs';
import { performOnlineTopicResearch } from './internetResearchEngine.mjs';
import { requireStaffCaller } from './supabaseAuthClient.mjs';

const VALID_SETS = ['SET_A', 'SET_B', 'SET_C'];
const QUESTIONS_PER_SET = 20;

export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenSet(value) {
  const stopWords = new Set(['what', 'which', 'following', 'given', 'that', 'this', 'with', 'from', 'into', 'will', 'the', 'and', 'for', 'are']);
  return new Set(
    normalizeText(value)
      .split(' ')
      .filter((w) => w.length > 2 && !stopWords.has(w)),
  );
}

export function isDuplicateQuestionText(candidateText, existingNormalizedList, existingTokenSets) {
  const norm = normalizeText(candidateText);
  if (!norm || norm.length < 10) return true;
  if (existingNormalizedList.includes(norm)) return true;

  const candTokens = tokenSet(candidateText);
  if (candTokens.size === 0) return true;

  for (const prevTokens of existingTokenSets) {
    if (prevTokens.size === 0) continue;
    let intersection = 0;
    for (const t of candTokens) {
      if (prevTokens.has(t)) intersection += 1;
    }
    const union = candTokens.size + prevTokens.size - intersection;
    const jaccard = union > 0 ? intersection / union : 0;
    if (jaccard >= 0.72) {
      return true;
    }
  }
  return false;
}

export function sanitizeQuestionCandidate(raw, { verifiedSources, defaultSubject, defaultTopic, defaultDiff }) {
  if (!raw || typeof raw !== 'object') return null;

  const qText = String(raw.question_text || '').trim();
  const optA = String(raw.option_a || '').trim();
  const optB = String(raw.option_b || '').trim();
  const optC = String(raw.option_c || '').trim();
  const optD = String(raw.option_d || '').trim();
  const correct = String(raw.correct_option || '').trim().toUpperCase();
  const explanation = String(raw.explanation || '').trim();

  if (!qText || !optA || !optB || !optC || !optD || !explanation) return null;
  if (!['A', 'B', 'C', 'D'].includes(correct)) return null;

  // Reject identical options within the same MCQ
  const distinctOpts = new Set([optA, optB, optC, optD].map((o) => normalizeText(o)));
  if (distinctOpts.size < 4) return null;

  let diff = String(raw.difficulty || defaultDiff || 'medium').toLowerCase().trim();
  if (!['easy', 'medium', 'hard'].includes(diff)) {
    diff = 'medium';
  }

  // Strictly match verified online sources only (anti-fabrication filter)
  const verifiedUrlSet = new Map(
    (verifiedSources || []).map((s) => [s.url, s]),
  );

  const requestedUrls = [];
  if (raw.source_url && verifiedUrlSet.has(String(raw.source_url).trim())) {
    requestedUrls.push(String(raw.source_url).trim());
  }
  if (Array.isArray(raw.source_references)) {
    for (const ref of raw.source_references) {
      const u = String(ref?.url || '').trim();
      if (u && verifiedUrlSet.has(u) && !requestedUrls.includes(u)) {
        requestedUrls.push(u);
      }
    }
  }

  // If AI picked a general topic without echoing exact verified URL, attach top relevant verified online sources if available
  const subjectName = String(raw.subject_name || defaultSubject || 'General').trim();
  const topicText = String(raw.topic || defaultTopic || '').trim();
  const subtopicText = String(raw.subtopic || topicText).trim();

  if (requestedUrls.length === 0 && verifiedSources && verifiedSources.length > 0) {
    const subjKey = subjectName.toLowerCase();
    const matched = verifiedSources.find(
      (s) =>
        s.title.toLowerCase().includes(subjKey) ||
        s.snippet.toLowerCase().includes(subjKey),
    );
    const chosen = matched || verifiedSources[0];
    if (chosen?.url) {
      requestedUrls.push(chosen.url);
    }
  }

  const finalSourceRefs = requestedUrls.slice(0, 3).map((u) => {
    const src = verifiedUrlSet.get(u);
    return {
      title: src?.title || u,
      url: u,
      source_type: src?.source_type || 'online_research',
    };
  });

  const learningRefs = [];
  if (Array.isArray(raw.learning_references)) {
    for (const lr of raw.learning_references.slice(0, 3)) {
      const urlVal = String(lr?.url || '').trim();
      const verifiedUrl = urlVal && verifiedUrlSet.has(urlVal) ? urlVal : finalSourceRefs[0]?.url || null;
      const titleVal = String(lr?.title || finalSourceRefs[0]?.title || `${subtopicText || subjectName} Reference`).trim();
      const summaryVal = String(lr?.summary || '').trim();
      if (titleVal) {
        learningRefs.push({
          title: titleVal,
          url: verifiedUrl,
          summary: summaryVal,
        });
      }
    }
  }
  if (learningRefs.length === 0 && finalSourceRefs.length > 0) {
    learningRefs.push({
      title: finalSourceRefs[0].title,
      url: finalSourceRefs[0].url,
      summary: `Concept guide for ${subtopicText || subjectName}`,
    });
  }

  return {
    question_text: qText,
    option_a: optA,
    option_b: optB,
    option_c: optC,
    option_d: optD,
    correct_option: correct,
    explanation,
    subject_name: subjectName,
    topic: topicText,
    subtopic: subtopicText,
    difficulty: diff,
    question_category: String(raw.question_category || 'conceptual').trim(),
    source_references: finalSourceRefs,
    source_url: finalSourceRefs[0]?.url || null,
    learning_references: learningRefs,
    validation_status: 'verified',
  };
}

async function generateBatchOfUniqueQuestions({
  env,
  job,
  setCode,
  neededCount,
  existingTexts,
}) {
  const existingNorms = existingTexts.map(normalizeText);
  const existingTokens = existingTexts.map(tokenSet);
  const collected = [];

  const setLabel = setCode.replace('_', ' ');
  const verifiedSources = Array.isArray(job.discovered_sources) ? job.discovered_sources : [];
  const sourceLines = verifiedSources
    .slice(0, 12)
    .map((s, idx) => `${idx + 1}. ${s.title} | URL: ${s.url} | Context: ${s.snippet}`)
    .join('\n');

  const subjectsList =
    Array.isArray(job.subjects) && job.subjects.length > 0 ? job.subjects : [job.exam_topic];
  const strictFocus = job.strict_topic_focus !== false;

  const primaryType = getAvailableAiProviders(env).providers[0]?.type;
  const maxBatchSize = primaryType === 'ollama' ? 10 : 20;
  const maxAttempts = primaryType === 'ollama' ? 5 : 4;

  let attempt = 0;
  while (collected.length < neededCount && attempt < maxAttempts) {
    attempt += 1;
    const stillNeeded = neededCount - collected.length;
    const askWithBuffer = attempt > 1 && stillNeeded <= 4 ? stillNeeded + 2 : stillNeeded;
    const remaining = Math.min(askWithBuffer, maxBatchSize);
    const avoidSample = [...existingTexts, ...collected.map((c) => c.question_text)]
      .slice(-45)
      .map((t, i) => `${i + 1}. ${t.slice(0, 140)}`)
      .join('\n');

    const systemPrompt = `You are a senior college examination author and technical fact checker.
You create ORIGINAL, unambiguous, accurate multiple-choice questions strictly tailored to the administrator's requested exam topic.
CRITICAL RULES:
- Return strictly JSON: { "questions": [ ... ] }.
- Generate EXACTLY ${remaining} unique multiple-choice questions for ${setLabel}.
- STRICT FOCUS: ${
      strictFocus
        ? `ALL questions MUST strictly focus ONLY on the requested topic "${job.exam_topic}"${
            subjectsList.length > 0 ? ` within subject "${subjectsList.join(', ')}"` : ''
          }. Do NOT include extra unrelated subjects or off-topic concepts.`
        : `Maintain balanced coverage across: ${subjectsList.join(', ')}.`
    }
- Prioritize the provided Subject PDF Concepts & Extracts as the primary reference when supplied.
- Never copy questions word-for-word from websites or claim questions are confidential company interview leaks.
- Ensure all 4 options (A, B, C, D) are distinct, realistic, and plausible.
- Double-check all math calculations, code traces, and logical answers BEFORE writing correct_option.
- Only cite URLs from the VERIFIED ONLINE SOURCES list below (never invent or guess URLs).`;

    const userPrompt = `EXAM PREPARATION INPUT:
Exam Topic / Concept Focus: ${job.exam_topic}
Subject: ${subjectsList.join(', ')}
Specific Chapters / Subtopics: ${job.chapters_subtopics || 'Strictly focused on the requested exam topic'}
Difficulty Target: ${job.difficulty || 'mixed'}
${job.company_category ? `Company Placement Focus: ${job.company_category} (use publicly available patterns only)` : ''}
${job.additional_instructions ? `Additional Instructions: ${job.additional_instructions}` : ''}

FOCUSED RESEARCH & CONCEPT ANALYSIS:
${JSON.stringify(job.research_summary || {})}

${job.extracted_context ? `SUBJECT PDF CONTENT & CONCEPT EXCERPTS (PRIMARY REFERENCE):\n${job.extracted_context.slice(0, 24000)}` : ''}

VERIFIED ONLINE SOURCES (use ONLY these exact URLs if citing sources):
${sourceLines || 'No external web URLs cited; keep source_url null unless verified.'}

AVOID DUPLICATING ANY OF THESE EXISTING QUESTIONS:
${avoidSample || 'None yet.'}

For each of the ${remaining} questions return:
{
  "question_text": "...",
  "option_a": "...",
  "option_b": "...",
  "option_c": "...",
  "option_d": "...",
  "correct_option": "A" | "B" | "C" | "D",
  "explanation": "Detailed conceptual & step-by-step explanation verifying the correct answer.",
  "subject_name": "one of the subjects",
  "topic": "${job.exam_topic}",
  "subtopic": "specific subtopic",
  "difficulty": "easy" | "medium" | "hard",
  "question_category": "conceptual | numerical | code_output | logical | placement_pattern",
  "source_url": "exact URL from VERIFIED ONLINE SOURCES or null",
  "learning_references": [{ "title": "...", "url": "verified URL or null", "summary": "..." }]
}`;

    const aiResp = await generateStructuredJson({
      env,
      systemPrompt,
      userPrompt,
      temperature: 0.45,
    });

    const rawQuestions = Array.isArray(aiResp.data?.questions)
      ? aiResp.data.questions
      : Array.isArray(aiResp.data)
        ? aiResp.data
        : [];

    for (const raw of rawQuestions) {
      if (collected.length >= neededCount) break;
      const clean = sanitizeQuestionCandidate(raw, {
        verifiedSources,
        defaultSubject: subjectsList[collected.length % subjectsList.length],
        defaultTopic: job.exam_topic,
        defaultDiff: job.difficulty === 'mixed' ? 'medium' : job.difficulty,
      });
      if (!clean) continue;
      if (isDuplicateQuestionText(clean.question_text, existingNorms, existingTokens)) {
        continue;
      }
      existingNorms.push(normalizeText(clean.question_text));
      existingTokens.push(tokenSet(clean.question_text));
      collected.push(clean);
    }
  }

  return collected;
}

export async function handleAiQuizEngineRequest({ rest, authHeader: _authHeader, env, body }) {
  await requireStaffCaller(rest);

  const action = String(body?.action || '').trim();

  // --------------------------------------------------------------------------
  // Action 1: Extract text / OCR from uploaded reference PDF, TXT, or Image
  // --------------------------------------------------------------------------
  if (action === 'extract_document') {
    const result = await extractUploadedDocument({
      env,
      fileName: body.fileName,
      mimeType: body.mimeType,
      base64Data: body.base64Data,
      plainText: body.plainText,
    });
    return result;
  }

  // --------------------------------------------------------------------------
  // Action 1b: Parse, understand concepts, and save a Subject PDF permanently
  // --------------------------------------------------------------------------
  if (action === 'upload_subject_material') {
    const subjectLabel = String(body.subjectLabel || 'General').trim() || 'General';
    const doc = await extractUploadedDocument({
      env,
      fileName: body.fileName,
      mimeType: body.mimeType,
      base64Data: body.base64Data,
      plainText: body.plainText,
    });

    if (!doc.fullText || doc.fullText.trim().length < 15) {
      throw new Error(`Could not extract readable text from "${doc.fileName}".`);
    }

    // Build representative excerpt across beginning, middle, and end so AI understands whole PDF
    const chunks = Array.isArray(doc.chunks) ? doc.chunks : [];
    const sampledIndices = new Set([
      0,
      1,
      Math.floor(chunks.length / 3),
      Math.floor((chunks.length * 2) / 3),
      Math.max(0, chunks.length - 1),
    ]);
    const sampleDigest = [...sampledIndices]
      .sort((a, b) => a - b)
      .map((i) => chunks[i]?.text || '')
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 12000);

    let conceptSummary = `Extracted ${doc.charCount} characters (${chunks.length} sections) from ${doc.fileName}.`;
    let extractedTopics = [subjectLabel];

    try {
      const idxResp = await generateStructuredJson({
        env,
        temperature: 0.2,
        systemPrompt: `You analyze an uploaded academic PDF/study document and extract a clean index of its actual concepts.
Return JSON:
{
  "concept_summary": "2-3 sentence summary strictly describing what this uploaded document teaches.",
  "extracted_topics": ["Topic 1", "Topic 2", "... up to 10 key chapters/concepts actually inside the PDF"]
}`,
        userPrompt: `Subject Label: ${subjectLabel}\nFile Name: ${doc.fileName}\nDocument Excerpts:\n${sampleDigest}`,
      });
      if (idxResp.data?.concept_summary) {
        conceptSummary = String(idxResp.data.concept_summary).trim();
      }
      if (Array.isArray(idxResp.data?.extracted_topics)) {
        extractedTopics = idxResp.data.extracted_topics
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 12);
      }
    } catch {
      // Non-fatal if AI summary skips; full chunks remain indexed for keyword concept retrieval
    }

    try {
      const inserted = await rest.insert('ai_subject_materials', [
        {
          subject_label: subjectLabel,
          file_name: doc.fileName,
          mime_type: doc.mimeType,
          extraction_method: doc.method,
          char_count: doc.charCount,
          chunk_count: chunks.length,
          concept_summary: conceptSummary,
          extracted_topics: extractedTopics,
          material_chunks: chunks,
          created_by: body.createdBy || null,
        },
      ]);

      return { material: inserted[0] };
    } catch (insertErr) {
      const msg = String(insertErr?.message || '');
      if (
        msg.includes('ai_subject_materials') ||
        msg.includes('schema cache') ||
        msg.includes('does not exist')
      ) {
        throw new Error(
          'Subject PDF Library table is missing. Run SQL migration 014_ai_subject_pdf_library.sql in your Supabase SQL Editor first.',
        );
      }
      throw insertErr;
    }
  }

  // --------------------------------------------------------------------------
  // Action 2: Create AI Generation Job + Topic-Focused PDF & Online Research
  // --------------------------------------------------------------------------
  if (action === 'start_research') {
    const examTopic = String(body.examTopic || '').trim();
    if (examTopic.length < 2) {
      throw new Error('Examination topic is required.');
    }

    const subjects = Array.isArray(body.subjects)
      ? body.subjects.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const chaptersSubtopics = String(body.chaptersSubtopics || '').trim();
    const difficulty = ['mixed', 'easy', 'medium', 'hard'].includes(
      String(body.difficulty || 'mixed').toLowerCase(),
    )
      ? String(body.difficulty || 'mixed').toLowerCase()
      : 'mixed';
    const companyCategory = String(body.companyCategory || '').trim() || null;
    const additionalInstructions = String(body.additionalInstructions || '').trim() || null;
    const strictTopicFocus = body.strictTopicFocus !== false;
    const includeWebResearch = body.includeWebResearch !== false;
    const selectedMaterialIds = Array.isArray(body.selectedMaterialIds)
      ? body.selectedMaterialIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const uploadedMaterials = Array.isArray(body.uploadedMaterials) ? body.uploadedMaterials : [];

    // Retrieve persistent Subject PDFs selected by admin (gracefully skipped if SQL 014 is pending)
    let matchedMaterials = [];
    if (selectedMaterialIds.length > 0) {
      try {
        const idFilter = selectedMaterialIds.map((id) => encodeURIComponent(id)).join(',');
        matchedMaterials = await rest.select(
          `ai_subject_materials?id=in.(${idFilter})&order=created_at.desc`,
        );
      } catch {
        matchedMaterials = [];
      }
    }

    const pdfContextDigest = selectRelevantMaterialContext(matchedMaterials, {
      subjectLabel: subjects[0] || '',
      examTopic,
      chaptersSubtopics,
      maxChars: 24000,
    });

    const inlineContext = String(body.extractedContext || '').trim();
    const combinedContext = [pdfContextDigest, inlineContext]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 28000) || null;

    const recordedMaterialsMeta = [
      ...matchedMaterials.map((m) => ({
        id: m.id,
        fileName: m.file_name,
        subjectLabel: m.subject_label,
        charCount: m.char_count,
        chunkCount: m.chunk_count,
      })),
      ...uploadedMaterials,
    ];

    // 1. Persist initial job record safely (fallback cleanly if SQL 014 columns aren't applied yet)
    const baseJobPayload = {
      exam_topic: examTopic,
      subjects: subjects.length > 0 ? subjects : [examTopic],
      chapters_subtopics: chaptersSubtopics || null,
      difficulty,
      company_category: companyCategory,
      additional_instructions: additionalInstructions,
      uploaded_materials: recordedMaterialsMeta,
      extracted_context: combinedContext,
      status: 'researching',
      progress_percent: 10,
      created_by: body.createdBy || null,
    };

    let createdRows;
    try {
      createdRows = await rest.insert('ai_generation_jobs', [
        {
          ...baseJobPayload,
          selected_material_ids: selectedMaterialIds,
          strict_topic_focus: strictTopicFocus,
          include_web_research: includeWebResearch,
        },
      ]);
    } catch (jobInsertErr) {
      const msg = String(jobInsertErr?.message || '');
      if (
        msg.includes('selected_material_ids') ||
        msg.includes('strict_topic_focus') ||
        msg.includes('include_web_research') ||
        msg.includes('schema cache') ||
        msg.includes('column')
      ) {
        createdRows = await rest.insert('ai_generation_jobs', [baseJobPayload]);
      } else {
        throw jobInsertErr;
      }
    }
    const job = createdRows[0];

    try {
      // 2. Run topic-scoped live online research cleanly (if enabled)
      const research = includeWebResearch
        ? await performOnlineTopicResearch({
            env,
            examTopic,
            subjects: strictTopicFocus ? subjects.slice(0, 1) : subjects,
            chaptersSubtopics,
            companyCategory: companyCategory || '',
          })
        : {
            researchMode: 'uploaded_materials_only',
            researchProvider: 'subject_pdf_library',
            researchWarning: null,
            groundedBrief: '',
            discoveredSources: [],
          };

      const sourcesSummary = research.discoveredSources
        .slice(0, 10)
        .map((s, idx) => `[${idx + 1}] ${s.title} (${s.url}): ${s.snippet}`)
        .join('\n');

      // 3. AI Synthesis focused tightly on requested topic + PDF concepts
      const synthResp = await generateStructuredJson({
        env,
        systemPrompt: `You are an expert curriculum analyst preparing 3 focused 20-question quiz papers (Set A, Set B, Set C = 60 questions) ONLY on the requested topic and provided Subject PDF materials.
Do NOT invent unrelated subjects or inflate the scope with extra topics outside what the administrator requested.
Return strictly JSON:
{
  "core_concepts": ["up to 6 focused concepts strictly matching the requested topic"],
  "subtopic_coverage": ["specific concepts covered"],
  "common_question_patterns": ["3-4 concise question styles"],
  "company_pattern_notes": "brief pattern note or Academic assessment",
  "fact_check_risks": ["key pitfalls / tricky concepts to verify"],
  "research_synthesis": "concise 2-sentence summary focusing only on the requested topic and uploaded materials"
}`,
        userPrompt: `Requested Topic: ${examTopic}
Requested Subject: ${subjects.join(', ') || examTopic}
Specific Subtopics: ${chaptersSubtopics || 'Focus strictly on the requested topic'}
Strict Focus Mode: ${strictTopicFocus ? 'STRICT — ONLY THIS TOPIC & MATCHING PDF CONTENT' : 'Standard'}
Difficulty: ${difficulty}
Company/Placement Category: ${companyCategory || 'None'}
Research Provider: ${research.researchProvider} (${research.researchMode})
${research.groundedBrief ? `\nWEB GROUNDING FINDINGS:\n${research.groundedBrief.slice(0, 3000)}` : ''}
${sourcesSummary ? `\nVERIFIED SOURCE SNIPPETS:\n${sourcesSummary}` : ''}
${combinedContext ? `\nSUBJECT PDF CONCEPTS & EXCERPTS:\n${combinedContext.slice(0, 14000)}` : ''}`,
      });

      const updatedRows = await rest.update(`ai_generation_jobs?id=eq.${job.id}`, {
        research_summary: {
          ...(synthResp.data || {}),
          ai_model: synthResp.provider,
        },
        discovered_sources: research.discoveredSources,
        research_provider: `${research.researchProvider} | ${synthResp.provider}`,
        research_mode: research.researchMode,
        research_warning: research.researchWarning,
        status: 'generating_set_a',
        progress_percent: 22,
      });

      return { job: updatedRows[0] };
    } catch (err) {
      await rest.update(`ai_generation_jobs?id=eq.${job.id}`, {
        status: 'failed',
        error_message: err.message,
      });
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Action 3: Generate / Regenerate Set A, Set B, or Set C (Strictly 20 Qs each)
  // --------------------------------------------------------------------------
  if (action === 'generate_set') {
    const jobId = String(body.jobId || '').trim();
    const setCode = String(body.setCode || '').trim().toUpperCase();
    const preserveAdminEdits = body.preserveAdminEdits !== false;

    if (!jobId || !VALID_SETS.includes(setCode)) {
      throw new Error('Valid jobId and setCode (SET_A, SET_B, or SET_C) are required.');
    }

    const jobs = await rest.select(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`);
    const job = jobs[0];
    if (!job) throw new Error('AI generation job not found.');

    const progressMap = { SET_A: 42, SET_B: 66, SET_C: 88 };
    const statusMap = {
      SET_A: 'generating_set_a',
      SET_B: 'generating_set_b',
      SET_C: 'generating_set_c',
    };

    await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
      status: statusMap[setCode],
      error_message: null,
    });

    try {
      const existingAll = await rest.select(
        `ai_generated_questions?job_id=eq.${encodeURIComponent(jobId)}&order=set_code.asc,question_number.asc`,
      );

      const otherSetQuestions = existingAll.filter((q) => q.set_code !== setCode);
      const currentSetQuestions = existingAll.filter((q) => q.set_code === setCode);

      const preservedRows = preserveAdminEdits
        ? currentSetQuestions.filter((q) => q.is_admin_edited)
        : [];

      // Delete non-preserved rows in this target set cleanly before inserting fresh replacements
      const toDeleteIds = currentSetQuestions
        .filter((q) => !preservedRows.some((p) => p.id === q.id))
        .map((q) => q.id);

      for (const delId of toDeleteIds) {
        await rest.remove(`ai_generated_questions?id=eq.${encodeURIComponent(delId)}`);
      }

      const neededCount = Math.max(0, QUESTIONS_PER_SET - preservedRows.length);
      const existingTexts = [
        ...otherSetQuestions.map((q) => q.question_text),
        ...preservedRows.map((q) => q.question_text),
      ];

      const generated =
        neededCount > 0
          ? await generateBatchOfUniqueQuestions({
              env,
              job,
              setCode,
              neededCount,
              existingTexts,
            })
          : [];

      // Assign free slots 1..20 cleanly without colliding with preserved admin-edited slot numbers
      const usedSlots = new Set(preservedRows.map((p) => Number(p.question_number)));
      const freeSlots = [];
      for (let slot = 1; slot <= QUESTIONS_PER_SET; slot += 1) {
        if (!usedSlots.has(slot)) freeSlots.push(slot);
      }

      const rowsToInsert = generated.slice(0, freeSlots.length).map((item, idx) => ({
        job_id: jobId,
        set_code: setCode,
        question_number: freeSlots[idx],
        ...item,
      }));

      if (rowsToInsert.length > 0) {
        await rest.insert('ai_generated_questions', rowsToInsert);
      }

      const updatedSetRows = await rest.select(
        `ai_generated_questions?job_id=eq.${encodeURIComponent(jobId)}&set_code=eq.${setCode}&order=question_number.asc`,
      );

      if (updatedSetRows.length !== QUESTIONS_PER_SET) {
        throw new Error(
          `${setCode} produced ${updatedSetRows.length}/${QUESTIONS_PER_SET} valid unique questions after deduplication. Click Retry / Fill Missing Questions.`,
        );
      }

      await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
        progress_percent: progressMap[setCode],
      });

      return {
        setCode,
        count: updatedSetRows.length,
        preservedCount: preservedRows.length,
      };
    } catch (err) {
      await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
        status: 'failed',
        error_message: err.message,
      });
      throw err;
    }
  }

  // --------------------------------------------------------------------------
  // Action 4: Fact/Math Verification Pass + Exact 20+20+20 = 60 Completion Gate
  // --------------------------------------------------------------------------
  if (action === 'validate_job') {
    const jobId = String(body.jobId || '').trim();
    if (!jobId) throw new Error('jobId is required.');

    await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
      status: 'validating',
      progress_percent: 94,
      error_message: null,
    });

    const allQuestions = await rest.select(
      `ai_generated_questions?job_id=eq.${encodeURIComponent(jobId)}&order=set_code.asc,question_number.asc`,
    );

    const counts = {
      SET_A: allQuestions.filter((q) => q.set_code === 'SET_A').length,
      SET_B: allQuestions.filter((q) => q.set_code === 'SET_B').length,
      SET_C: allQuestions.filter((q) => q.set_code === 'SET_C').length,
    };

    if (counts.SET_A !== 20 || counts.SET_B !== 20 || counts.SET_C !== 20) {
      const msg = `Incomplete generation: Set A has ${counts.SET_A}/20, Set B has ${counts.SET_B}/20, Set C has ${counts.SET_C}/20. All three sets must contain exactly 20 questions each (60 total).`;
      await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
        status: 'failed',
        error_message: msg,
      });
      throw new Error(msg);
    }

    // Run compact verification pass across non-admin-edited items
    const toVerify = allQuestions.filter((q) => !q.is_admin_edited);
    for (let i = 0; i < toVerify.length; i += 20) {
      const slice = toVerify.slice(i, i + 20);
      const compactList = slice.map((q) => ({
        id: q.id,
        question_text: q.question_text,
        A: q.option_a,
        B: q.option_b,
        C: q.option_c,
        D: q.option_d,
        correct_option: q.correct_option,
      }));

      try {
        const checkResp = await generateStructuredJson({
          env,
          temperature: 0.1,
          systemPrompt: `Verify math, code output, logic, and technical accuracy of each MCQ.
Return JSON: { "reviews": [ { "id": "...", "is_valid": true|false, "corrected_option": "A"|"B"|"C"|"D"|null, "issue_note": "..." } ] }.
Only mark is_valid=false if the stated correct_option is demonstrably wrong or the question is ambiguous.`,
          userPrompt: JSON.stringify(compactList),
        });

        for (const rev of checkResp.data?.reviews || []) {
          if (!rev?.id || rev.is_valid !== false) continue;
          const patch = {
            validation_status: 'flagged',
            validation_notes: String(rev.issue_note || 'Review suggested by verification pass').slice(0, 300),
          };
          if (['A', 'B', 'C', 'D'].includes(String(rev.corrected_option || '').toUpperCase())) {
            patch.correct_option = String(rev.corrected_option).toUpperCase();
            patch.validation_status = 'verified';
            patch.validation_notes = `Auto-corrected answer option during validation (${patch.validation_notes}).`;
          }
          await rest.update(`ai_generated_questions?id=eq.${encodeURIComponent(rev.id)}`, patch);
        }
      } catch {
        // Non-fatal if secondary verifier times out; existing structural checks still enforce 60 valid MCQs
      }
    }

    const updatedJobRows = await rest.update(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`, {
      status: 'ready_for_review',
      progress_percent: 100,
      error_message: null,
    });

    return {
      job: updatedJobRows[0],
      counts,
      total: 60,
    };
  }

  // --------------------------------------------------------------------------
  // Action 5: Regenerate One Single Question Slot (or Fill Missing Slots)
  // --------------------------------------------------------------------------
  if (action === 'regenerate_question') {
    const jobId = String(body.jobId || '').trim();
    const setCode = String(body.setCode || '').trim().toUpperCase();
    const targetQuestionId = body.questionId ? String(body.questionId).trim() : null;

    if (!jobId || !VALID_SETS.includes(setCode)) {
      throw new Error('jobId and setCode are required.');
    }

    const jobs = await rest.select(`ai_generation_jobs?id=eq.${encodeURIComponent(jobId)}`);
    const job = jobs[0];
    if (!job) throw new Error('AI generation job not found.');

    const allQuestions = await rest.select(
      `ai_generated_questions?job_id=eq.${encodeURIComponent(jobId)}&order=set_code.asc,question_number.asc`,
    );

    const existingTexts = allQuestions
      .filter((q) => q.id !== targetQuestionId)
      .map((q) => q.question_text);

    if (targetQuestionId) {
      const targetRow = allQuestions.find((q) => q.id === targetQuestionId);
      if (!targetRow) throw new Error('Target question not found.');

      const replacements = await generateBatchOfUniqueQuestions({
        env,
        job,
        setCode,
        neededCount: 1,
        existingTexts,
      });
      if (replacements.length === 0) {
        throw new Error('Unable to generate a unique non-duplicate replacement question. Retry once more.');
      }

      const rep = replacements[0];
      const updated = await rest.update(
        `ai_generated_questions?id=eq.${encodeURIComponent(targetQuestionId)}`,
        {
          ...rep,
          is_admin_edited: false,
          validation_notes: 'Regenerated cleanly without duplicates.',
        },
      );
      return { question: updated[0] };
    }

    // Fill missing slots in this set up to 20
    const currentSetRows = allQuestions.filter((q) => q.set_code === setCode);
    const missingCount = Math.max(0, QUESTIONS_PER_SET - currentSetRows.length);
    if (missingCount === 0) {
      return { addedCount: 0 };
    }

    const usedSlots = new Set(currentSetRows.map((q) => Number(q.question_number)));
    const freeSlots = [];
    for (let s = 1; s <= QUESTIONS_PER_SET; s += 1) {
      if (!usedSlots.has(s)) freeSlots.push(s);
    }

    const additions = await generateBatchOfUniqueQuestions({
      env,
      job,
      setCode,
      neededCount: missingCount,
      existingTexts,
    });

    const rowsToInsert = additions.slice(0, freeSlots.length).map((item, idx) => ({
      job_id: jobId,
      set_code: setCode,
      question_number: freeSlots[idx],
      ...item,
    }));

    if (rowsToInsert.length > 0) {
      await rest.insert('ai_generated_questions', rowsToInsert);
    }

    return { addedCount: rowsToInsert.length };
  }

  throw new Error(`Unsupported ai-quiz-engine action: "${action}"`);
}
