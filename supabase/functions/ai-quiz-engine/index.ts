import { serveEdgeWorkflow } from '../_shared/denoAdapter.ts';
import { handleAiQuizEngineRequest } from '../_shared/aiQuizWorkflow.mjs';

serveEdgeWorkflow(handleAiQuizEngineRequest);
