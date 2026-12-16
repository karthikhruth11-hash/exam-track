import { handleAiAnswerMentorRequest } from '../supabase/functions/_shared/aiAnswerMentorWorkflow.mjs';
import { createVercelOrNodeHandler } from '../server/lib/httpAdapter.mjs';

export const config = {
  maxDuration: 60,
};

export default createVercelOrNodeHandler(handleAiAnswerMentorRequest);
