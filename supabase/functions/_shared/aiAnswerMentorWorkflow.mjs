/**
 * Post-Exam AI Incorrect-Answer Learning System Workflow:
 * Strictly checks that the signed-in student owns the exam result AND result_status = 'published'.
 * Never runs before exam submission & teacher result publication.
 */
import { generateStructuredJson } from './aiProviderClient.mjs';
import { performOnlineTopicResearch } from './internetResearchEngine.mjs';

function sanitizePracticeQuestions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const valid = [];
  for (const item of rawList.slice(0, 3)) {
    const qText = String(item?.question_text || '').trim();
    const opts = item?.options || {};
    const optA = String(opts.A || item?.option_a || '').trim();
    const optB = String(opts.B || item?.option_b || '').trim();
    const optC = String(opts.C || item?.option_c || '').trim();
    const optD = String(opts.D || item?.option_d || '').trim();
    const ans = String(item?.correct_option || '').trim().toUpperCase();
    const exp = String(item?.explanation || '').trim();
    if (qText && optA && optB && optC && optD && ['A', 'B', 'C', 'D'].includes(ans) && exp) {
      valid.push({
        question_text: qText,
        options: { A: optA, B: optB, C: optC, D: optD },
        correct_option: ans,
        explanation: exp,
      });
    }
  }
  return valid;
}

export async function handleAiAnswerMentorRequest({ rest, env, body }) {
  const examResultId = String(body?.examResultId || '').trim();
  const targetQuestionId = body?.questionId ? String(body.questionId).trim() : null;
  const forceRegenerate = Boolean(body?.forceRegenerate);

  if (!examResultId) {
    throw new Error('examResultId is required.');
  }

  // Strictly verified via PostgreSQL SECURITY DEFINER RPC using the caller's JWT:
  // fails immediately if result is not 'published' or belongs to another student!
  const incorrectItems = await rest.rpc('student_get_published_incorrect_questions', {
    p_exam_result_id: examResultId,
  });

  if (!Array.isArray(incorrectItems) || incorrectItems.length === 0) {
    return {
      guides: [],
      message: 'Great job — no incorrect answers found on this published examination.',
    };
  }

  // Filter strictly to requested question or all questions missing cached guides
  const itemsToProcess = incorrectItems.filter((item) => {
    if (targetQuestionId && item.question_id !== targetQuestionId) {
      return false;
    }
    if (forceRegenerate) return true;
    return !item.guide_id;
  });

  if (itemsToProcess.length === 0) {
    return { guides: incorrectItems };
  }

  // Determine student_id cleanly via student_id lookup on exam_results (RLS-protected)
  const erRows = await rest.select(
    `exam_results?id=eq.${encodeURIComponent(examResultId)}&select=id,student_id,attempt_id`,
  );
  const erRecord = erRows[0];
  if (!erRecord) {
    const err = new Error('Published exam result record inaccessible.');
    err.statusCode = 403;
    throw err;
  }

  for (const item of itemsToProcess) {
    const optionMap = {
      A: item.option_a,
      B: item.option_b,
      C: item.option_c,
      D: item.option_d,
    };

    const existingSources = [
      ...(Array.isArray(item.source_references) ? item.source_references : []),
      ...(Array.isArray(item.learning_references) ? item.learning_references : []),
    ].filter((r) => r?.url);

    // Run live internet educational link lookup if question lacked metadata links
    let verifiedSources = existingSources;
    if (verifiedSources.length === 0) {
      try {
        const searchTopic = [item.subject_name, item.subtopic, item.question_text.slice(0, 90)]
          .filter(Boolean)
          .join(' ');
        const research = await performOnlineTopicResearch({
          env,
          examTopic: searchTopic,
          subjects: item.subject_name ? [item.subject_name] : [],
        });
        verifiedSources = research.discoveredSources.slice(0, 4).map((s) => ({
          title: s.title,
          url: s.url,
        }));
      } catch {
        verifiedSources = [];
      }
    }

    const aiResp = await generateStructuredJson({
      env,
      temperature: 0.3,
      systemPrompt: `You are an encouraging, thorough college academic mentor helping a student learn from an examination mistake.
Return strictly JSON:
{
  "subject_name": "...",
  "subtopic": "...",
  "why_incorrect": "Explain clearly why the student's chosen option (or skipping the question) is wrong.",
  "detailed_explanation": "Clear step-by-step derivation or conceptual proof showing why the correct answer holds.",
  "learning_material": "Focused study summary, formulas, or key rules the student should revise.",
  "practice_questions": [
    {
      "question_text": "...",
      "options": { "A": "...", "B": "...", "C": "...", "D": "..." },
      "correct_option": "A"|"B"|"C"|"D",
      "explanation": "..."
    }
  ]
}
Include 2 original related practice questions so the student can immediately test mastery.`,
      userPrompt: `Question: ${item.question_text}
Options:
A) ${item.option_a}
B) ${item.option_b}
C) ${item.option_c}
D) ${item.option_d}

Student Selected: ${item.selected_option ? `${item.selected_option} (${optionMap[item.selected_option] || ''})` : 'Unanswered (Skipped)'}
Correct Answer: ${item.correct_option} (${optionMap[item.correct_option] || ''})
Existing Explanation: ${item.base_explanation || 'None'}
Known Subject / Topic: ${item.subject_name || 'General'} / ${item.subtopic || item.topic || 'Concept'}`,
    });

    const parsed = aiResp.data || {};
    const guideRow = {
      exam_result_id: erRecord.id,
      attempt_id: erRecord.attempt_id,
      student_id: erRecord.student_id,
      question_id: item.question_id,
      selected_option: item.selected_option || null,
      correct_option: item.correct_option,
      why_incorrect: String(parsed.why_incorrect || 'Review the conceptual difference between your choice and the correct answer.').trim(),
      detailed_explanation: String(parsed.detailed_explanation || item.base_explanation || 'Detailed solution generated.').trim(),
      subject_name: String(parsed.subject_name || item.subject_name || 'General Concept').trim(),
      subtopic: String(parsed.subtopic || item.subtopic || item.topic || 'Core Concept').trim(),
      learning_material: String(parsed.learning_material || parsed.detailed_explanation || '').trim(),
      practice_questions: sanitizePracticeQuestions(parsed.practice_questions),
      source_links: verifiedSources.slice(0, 4),
      ai_provider: aiResp.provider,
    };

    await rest.insert('ai_post_exam_learning_guides', [guideRow], {
      upsert: true,
      onConflict: 'attempt_id,question_id',
    });
  }

  const refreshed = await rest.rpc('student_get_published_incorrect_questions', {
    p_exam_result_id: examResultId,
  });

  return { guides: refreshed };
}
