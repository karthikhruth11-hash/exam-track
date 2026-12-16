import { handleAiSecurityAnalyzerRequest } from '../supabase/functions/_shared/aiSecurityAnalyzerWorkflow.mjs';
import { createVercelOrNodeHandler } from '../server/lib/httpAdapter.mjs';

export const config = {
  maxDuration: 60,
};

export default createVercelOrNodeHandler(handleAiSecurityAnalyzerRequest);
