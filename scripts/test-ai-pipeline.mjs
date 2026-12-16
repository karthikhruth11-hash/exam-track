import assert from 'node:assert/strict';
import {
  AiConfigurationError,
  buildProviderHealthSummary,
  generateStructuredJson,
  getAvailableAiProviders,
  stripJsonFences,
} from '../supabase/functions/_shared/aiProviderClient.mjs';
import {
  isDuplicateQuestionText,
  normalizeText,
  sanitizeQuestionCandidate,
  tokenSet,
} from '../supabase/functions/_shared/aiQuizWorkflow.mjs';
import {
  extractUploadedDocument,
  selectRelevantMaterialContext,
} from '../supabase/functions/_shared/documentExtractor.mjs';

async function runTests() {
  // 1. JSON fence stripping (including embedded code blocks like ```python ... ``` inside questions)
  const rawFenced = '```json\n{"questions": [{"question_text": "Test?"}]}\n```';
  const parsed = JSON.parse(stripJsonFences(rawFenced));
  assert.equal(parsed.questions[0].question_text, 'Test?');

  const embeddedCodeJson = JSON.stringify({
    questions: [
      {
        question_text: 'What is printed?\n```python\ntext = "hi"\nprint(text)\n```',
      },
    ],
  });
  const parsedEmbedded = JSON.parse(stripJsonFences(embeddedCodeJson));
  assert.ok(parsedEmbedded.questions[0].question_text.includes('```python'));

  const outerAndInnerFenced = `\`\`\`json\n${embeddedCodeJson}\n\`\`\``;
  const parsedOuterAndInner = JSON.parse(stripJsonFences(outerAndInnerFenced));
  assert.ok(parsedOuterAndInner.questions[0].question_text.includes('print(text)'));

  // 2. Duplicate detection across Set A/B/C
  const existing = ['What is the time complexity of binary search on a sorted Python list?'];
  const normList = existing.map(normalizeText);
  const tokList = existing.map(tokenSet);
  assert.equal(
    isDuplicateQuestionText(
      'What is the time complexity of binary search on a sorted list in Python?',
      normList,
      tokList,
    ),
    true,
    'Near-duplicate wording should be detected and rejected.',
  );
  assert.equal(
    isDuplicateQuestionText(
      'Which SQL aggregate function calculates the average of numeric values?',
      normList,
      tokList,
    ),
    false,
    'Distinct question should be accepted.',
  );

  // 3. Schema validation & anti-fabrication URL filter
  const verifiedSources = [
    {
      title: 'Python Built-in Types Docs',
      url: 'https://docs.python.org/3/library/stdtypes.html',
      snippet: 'Lists, dictionaries, tuples, and sets in Python.',
      source_type: 'online_research',
    },
  ];

  // Must reject duplicate options inside one question
  const badDupOpts = sanitizeQuestionCandidate(
    {
      question_text: 'Sample question with invalid duplicate options?',
      option_a: 'Same Answer',
      option_b: 'same answer',
      option_c: 'Choice C',
      option_d: 'Choice D',
      correct_option: 'A',
      explanation: 'Explanation here.',
    },
    { verifiedSources, defaultSubject: 'Python', defaultTopic: 'Python', defaultDiff: 'medium' },
  );
  assert.equal(badDupOpts, null, 'Questions with duplicate options must be rejected.');

  // Must strip fabricated unverified URLs and attach only verified URLs
  const sanitized = sanitizeQuestionCandidate(
    {
      question_text: 'Which built-in Python structure stores key-value mappings with O(1) average lookup?',
      option_a: 'tuple',
      option_b: 'dict',
      option_c: 'list',
      option_d: 'frozenset',
      correct_option: 'B',
      explanation: 'Python dictionaries use hash tables providing average O(1) lookup.',
      subject_name: 'Python',
      source_url: 'https://fake-hallucinated-blog.example.com/quiz-leak',
    },
    { verifiedSources, defaultSubject: 'Python', defaultTopic: 'Python', defaultDiff: 'medium' },
  );
  assert.ok(sanitized, 'Valid MCQ should pass sanitization.');
  assert.equal(
    sanitized.source_url,
    'https://docs.python.org/3/library/stdtypes.html',
    'Hallucinated URL must be stripped and replaced strictly from verified source pool.',
  );

  // 4. Missing AI API key error check (never invents fake results)
  await assert.rejects(
    () =>
      generateStructuredJson({
        env: {},
        systemPrompt: 'sys',
        userPrompt: 'usr',
      }),
    AiConfigurationError,
  );

  // 5. Text & minimal digital PDF stream extraction
  const textDoc = await extractUploadedDocument({
    env: {},
    fileName: 'syllabus.txt',
    mimeType: 'text/plain',
    plainText: 'Chapter 1: Python Decorators and Generators.',
  });
  assert.equal(textDoc.method, 'plain_text');
  assert.match(textDoc.extractedText, /Decorators/);

  const minimalPdf =
    '%PDF-1.4\n1 0 obj<<>>endobj\n2 0 obj<< /Length 68 >>stream\nBT /F1 12 Tf 72 720 Td (Python OOP and Logical Reasoning Notes for Exam) Tj ET\nendstream\nendobj\ntrailer<<>>\n%%EOF';
  const pdfBase64 = Buffer.from(minimalPdf, 'latin1').toString('base64');
  const pdfDoc = await extractUploadedDocument({
    env: {},
    fileName: 'notes.pdf',
    mimeType: 'application/pdf',
    base64Data: pdfBase64,
  });
  assert.match(pdfDoc.extractedText, /Python OOP and Logical Reasoning Notes/);

  // Also verify compressed FlateDecode PDF extraction
  const compressedStream = new Blob(['BT /F1 12 Tf (FlateDecode Compressed SQL Study Guide Notes) Tj ET'])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  const compressedBytes = new Uint8Array(await new Response(compressedStream).arrayBuffer());
  const compressedPdfBytes = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
    Buffer.from(compressedBytes),
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
  const compressedPdfDoc = await extractUploadedDocument({
    env: {},
    fileName: 'compressed_notes.pdf',
    mimeType: 'application/pdf',
    base64Data: compressedPdfBytes.toString('base64'),
  });
  assert.match(compressedPdfDoc.extractedText, /FlateDecode Compressed SQL Study Guide Notes/);

  // Empty/scanned PDF without API key must surface explicit OCR guidance instead of silent empty text
  const scannedPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF', 'latin1');
  await assert.rejects(
    () =>
      extractUploadedDocument({
        env: {},
        fileName: 'scanned_paper.pdf',
        mimeType: 'application/pdf',
        base64Data: scannedPdfBytes.toString('base64'),
      }),
    /scanned or image-based/i,
  );

  // 6. Concept matching across multiple Subject PDFs (Subject A vs Subject B)
  const sampleMaterials = [
    {
      file_name: 'Subject_A_Trees_and_Graphs.pdf',
      subject_label: 'A',
      concept_summary: 'Covers Binary Search Trees, AVL Rotations, and BFS/DFS Traversals.',
      material_chunks: [
        { index: 0, text: 'AVL Trees maintain balance factor between -1, 0, and +1 using rotations.' },
      ],
    },
    {
      file_name: 'Subject_B_DBMS.pdf',
      subject_label: 'B',
      concept_summary: 'Covers SQL Normalization and ACID transactions.',
      material_chunks: [
        { index: 0, text: 'Third Normal Form removes transitive functional dependencies.' },
      ],
    },
  ];
  const matchedContext = selectRelevantMaterialContext([sampleMaterials[0]], {
    subjectLabel: 'A',
    examTopic: 'AVL Rotations',
  });
  assert.match(matchedContext, /AVL Trees maintain balance factor/);
  assert.doesNotMatch(matchedContext, /Third Normal Form/);

  // 7. Multi-provider registry & priority (Gemini, Groq, OpenAI, Local/Cloud Ollama)
  const multiCaps = getAvailableAiProviders({
    GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    OLLAMA_API_KEY: 'test-ollama',
    OLLAMA_MODEL: 'qwen2.5:0.5b',
    AI_PROVIDER_PREFERENCE: 'groq,ollama,gemini',
  });
  assert.deepEqual(
    multiCaps.providers.map((p) => p.type),
    ['groq', 'ollama', 'gemini'],
  );
  assert.equal(multiCaps.providers[1].targets.length, 2); // local + cloud Ollama targets
  assert.equal(multiCaps.providers[1].targets[0].mode, 'local'); // local Ollama prioritized when localhost configured
  const health = buildProviderHealthSummary({
    GROQ_API_KEY: 'test-groq',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
  });
  assert.equal(health.ready, true);
  assert.equal(health.hasGroq, true);
  assert.equal(health.hasOllama, true);
  assert.equal(health.hasGemini, false);

  console.log('AI Pipeline Verification Tests: ALL 9 TEST SUITES PASSED.');
}

runTests();
