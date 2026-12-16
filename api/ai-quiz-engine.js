import { handleAiQuizEngineRequest } from '../supabase/functions/_shared/aiQuizWorkflow.mjs';
import { createVercelOrNodeHandler } from '../server/lib/httpAdapter.mjs';

export const config = {
  maxDuration: 60,
};

export default createVercelOrNodeHandler(handleAiQuizEngineRequest);
