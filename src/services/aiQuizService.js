import { supabase } from '@/lib/supabaseClient';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

async function getAccessToken() {
  const client = ensureSupabaseClient();
  const { data, error } = await client.auth.getSession();
  if (error || !data?.session?.access_token) {
    throw new Error('Active authenticated session required.');
  }
  return data.session.access_token;
}

/**
 * Invokes an AI backend endpoint seamlessly across:
 * 1) Local Node server (/api/* via Vite proxy) or Vercel Serverless API (/api/*)
 * 2) Supabase Edge Functions fallback (supabase.functions.invoke)
 */
async function invokeAiBackend(endpointName, payload) {
  const client = ensureSupabaseClient();
  const token = await getAccessToken();

  let apiReachable = false;
  let apiFailureReason = null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 180000);

  try {
    const res = await fetch(`/api/${endpointName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      apiReachable = true;
      const json = await res.json();
      if (!res.ok || json?.ok === false) {
        throw new Error(json?.error || `AI endpoint error (HTTP ${res.status}).`);
      }
      return json?.data ?? json;
    }

    if (res.status === 404) {
      // Static deploy without /api routes: leave apiFailureReason null for Edge Function fallback
    } else if (res.status === 502 || res.status === 503 || res.status === 504) {
      apiFailureReason = `Local/API AI server is unreachable or restarting for /api/${endpointName} (HTTP ${res.status}). Ensure "npm run ai:server" is running and try again.`;
    } else {
      apiReachable = true;
      throw new Error(`Unexpected response from /api/${endpointName} (HTTP ${res.status}).`);
    }
  } catch (err) {
    if (apiReachable) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      apiFailureReason = `AI request to /api/${endpointName} timed out after 180 seconds. If uploading a large PDF, upload it into the Subject PDF Library first or use a smaller file.`;
    } else {
      apiFailureReason = `Connection to /api/${endpointName} was interrupted (${err?.message || 'network reset'}). Ensure "npm run ai:server" is running and retry.`;
    }
  } finally {
    clearTimeout(timeoutId);
  }

  const { data: edgeData, error: edgeErr } = await client.functions.invoke(endpointName, {
    body: payload || {},
  });

  if (edgeErr) {
    if (apiFailureReason) {
      throw new Error(apiFailureReason);
    }
    throw new Error(
      edgeErr.message ||
        `AI backend (${endpointName}) is not running yet. Start the local AI server with "npm run ai:server" (and configure GEMINI_API_KEY or OPENAI_API_KEY in .env.server) or deploy Supabase Edge Functions.`,
    );
  }

  if (edgeData?.ok === false) {
    throw new Error(edgeData.error || 'AI Edge Function returned an error.');
  }

  return edgeData?.data ?? edgeData;
}

/**
 * Checks whether local/Vercel /api/ai-health or Supabase Edge Function ai-health has an active AI provider key.
 */
export async function checkAiBackendHealth() {
  const client = ensureSupabaseClient();
  const token = await getAccessToken();

  try {
    const res = await fetch('/api/ai-health', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (res.ok && json?.ok) {
        return { reachable: true, ...json };
      }
    }
  } catch {
    // Ignore and check Supabase Edge Function fallback cleanly
  }

  try {
    const { data, error } = await client.functions.invoke('ai-health', { body: {} });
    if (!error && data?.ok) {
      return { reachable: true, ...data };
    }
  } catch {
    // Neither backend reachable yet
  }

  return {
    reachable: false,
    ready: false,
    hasGemini: false,
    hasGroq: false,
    hasOpenAi: false,
    hasOllama: false,
    runtime: 'none',
  };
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
