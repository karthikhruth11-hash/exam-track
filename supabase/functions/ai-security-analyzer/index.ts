import { serveEdgeWorkflow } from '../_shared/denoAdapter.ts';
import { handleAiSecurityAnalyzerRequest } from '../_shared/aiSecurityAnalyzerWorkflow.mjs';

serveEdgeWorkflow(handleAiSecurityAnalyzerRequest);
