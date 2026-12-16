import { serveEdgeWorkflow } from '../_shared/denoAdapter.ts';
import { handleAiAnswerMentorRequest } from '../_shared/aiAnswerMentorWorkflow.mjs';

serveEdgeWorkflow(handleAiAnswerMentorRequest);
