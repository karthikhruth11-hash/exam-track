/**
 * Unified Local SQLite RPC Dispatcher mapping every application & security RPC name cleanly.
 */
import { AUTH_RPC_HANDLERS, createHttpError } from './authRepo.mjs';
import { EXAM_WORKFLOW_RPC_HANDLERS } from './examWorkflowRepo.mjs';
import { SECURITY_AND_AI_RPC_HANDLERS } from './securityAndAiRepo.mjs';

const RPC_REGISTRY = {
  ...AUTH_RPC_HANDLERS,
  ...EXAM_WORKFLOW_RPC_HANDLERS,
  ...SECURITY_AND_AI_RPC_HANDLERS,
};

export function executeLocalRpc(db, caller, fnName, params = {}) {
  const cleanName = String(fnName || '').trim();
  const handler = RPC_REGISTRY[cleanName];
  if (!handler) {
    throw createHttpError(`Unsupported local database RPC "${cleanName}".`, 404);
  }
  return handler(db, caller, params || {});
}

export function getRegisteredRpcNames() {
  return Object.keys(RPC_REGISTRY).sort();
}
