import { handleAdminUsersRequest } from '../supabase/functions/_shared/adminUsersWorkflow.mjs';
import { createVercelOrNodeHandler } from '../server/lib/httpAdapter.mjs';

export const config = {
  maxDuration: 30,
};

export default createVercelOrNodeHandler(handleAdminUsersRequest);
