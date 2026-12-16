import {
  checkBackendHealthStatus,
  ensureSupabaseClient,
  invokeBackendEndpoint,
} from '@/services/aiBackendClient';

const invokeAiBackend = (endpointName, payload) => invokeBackendEndpoint(endpointName, payload);

/**
 * Checks whether local/Vercel /api/ai-health or Supabase Edge Function ai-health has an active AI provider key.
 */
export function checkAiBackendHealth() {
  return checkBackendHealthStatus();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx >= 0 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error(`Unable to read file "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

async function buildFilePayload(file) {
  const name = file.name || 'material';
  const type = file.type || 'application/octet-stream';

  if (
    type.startsWith('text/') ||
    /\.(txt|md|csv|json|py|java|js|sql|c|cpp)$/i.test(name)
  ) {
    const plainText = await file.text();
    return {
      fileName: name,
      mimeType: type || 'text/plain',
      plainText,
    };
  }

  const base64Data = await readFileAsBase64(file);
  return {
    fileName: name,
    mimeType: type,
    base64Data,
  };
}

export async function extractUploadedReferenceFile(file) {
  const filePayload = await buildFilePayload(file);
  return invokeAiBackend('ai-quiz-engine', {
    action: 'extract_document',
    ...filePayload,
  });
}

export async function uploadSubjectMaterial({ file, subjectLabel }) {
  const filePayload = await buildFilePayload(file);
  return invokeAiBackend('ai-quiz-engine', {
    action: 'upload_subject_material',
    subjectLabel: subjectLabel || 'General',
    ...filePayload,
  });
}

export async function fetchSubjectMaterials() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_list_subject_materials');
  if (error) {
    throw new Error(error.message || 'Unable to load saved Subject PDF library.');
  }
  return data || [];
}

export async function deleteSubjectMaterial(materialId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_delete_subject_material', {
    p_material_id: materialId,
  });
  if (error) {
    throw new Error(error.message || 'Unable to remove Subject PDF.');
  }
  return data;
}

export function startAiTopicResearch(payload) {
  return invokeAiBackend('ai-quiz-engine', {
    action: 'start_research',
    ...payload,
  });
}

export function generateAiQuestionSet({ jobId, setCode, preserveAdminEdits = true }) {
  return invokeAiBackend('ai-quiz-engine', {
    action: 'generate_set',
    jobId,
    setCode,
    preserveAdminEdits,
  });
}

export function validateAiJob(jobId) {
  return invokeAiBackend('ai-quiz-engine', {
    action: 'validate_job',
    jobId,
  });
}

export function regenerateAiSingleQuestion({ jobId, setCode, questionId = null }) {
  return invokeAiBackend('ai-quiz-engine', {
    action: 'regenerate_question',
    jobId,
    setCode,
    questionId,
  });
}

export async function fetchAiGenerationJobs() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_list_ai_generation_jobs');
  if (error) {
    throw new Error(error.message || 'Unable to load AI generation jobs.');
  }
  return data || [];
}

export async function fetchAiGenerationJobDetail(jobId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_ai_generation_job_detail', {
    p_job_id: jobId,
  });
  if (error) {
    throw new Error(error.message || 'Unable to load AI generation job details.');
  }
  return {
    job: data?.job || null,
    questions: Array.isArray(data?.questions) ? data.questions : [],
  };
}

export async function updateAiGeneratedQuestion(payload) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_update_ai_generated_question', {
    p_question_id: payload.id,
    p_question_text: payload.question_text,
    p_option_a: payload.option_a,
    p_option_b: payload.option_b,
    p_option_c: payload.option_c,
    p_option_d: payload.option_d,
    p_correct_option: payload.correct_option,
    p_explanation: payload.explanation,
    p_subject_name: payload.subject_name || null,
    p_topic: payload.topic || '',
    p_subtopic: payload.subtopic || '',
    p_difficulty: payload.difficulty || 'medium',
    p_question_category: payload.question_category || 'conceptual',
    p_source_url: payload.source_url || null,
    p_source_references: payload.source_references || null,
    p_learning_references: payload.learning_references || null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to save question modifications.');
  }
  return data;
}

export async function deleteAiGeneratedQuestion(questionId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_delete_ai_generated_question', {
    p_question_id: questionId,
  });
  if (error) {
    throw new Error(error.message || 'Unable to delete generated question.');
  }
  return data;
}

export async function publishAiSetsToBank(jobId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_publish_ai_sets_to_bank', {
    p_job_id: jobId,
  });
  if (error) {
    throw new Error(error.message || 'Failed to approve & publish AI sets.');
  }
  return data;
}

export async function fetchPublishedIncorrectQuestions(examResultId) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('student_get_published_incorrect_questions', {
    p_exam_result_id: examResultId,
  });
  if (error) {
    throw new Error(error.message || 'Unable to load incorrect questions for review.');
  }
  return data || [];
}

export function generatePostExamLearningGuides({
  examResultId,
  questionId = null,
  forceRegenerate = false,
}) {
  return invokeAiBackend('ai-answer-mentor', {
    examResultId,
    questionId,
    forceRegenerate,
  });
}
