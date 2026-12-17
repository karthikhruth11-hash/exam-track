import { serveEdgeWorkflow } from '../_shared/denoAdapter.ts';
import { handleAdminUsersRequest } from '../_shared/adminUsersWorkflow.mjs';

serveEdgeWorkflow(handleAdminUsersRequest);
