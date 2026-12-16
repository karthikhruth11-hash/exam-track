import { supabase } from '@/lib/supabaseClient';
import {
  recordExamSecurityEvent,
  syncExamSecurityEvents,
} from '@/services/examSecurityService';

function getSecurityStateStorageKey(attemptId) {
  return `examtrack_sec_state_${attemptId}`;
}

function getSecurityQueueStorageKey(attemptId) {
  return `examtrack_sec_queue_${attemptId}`;
}

export function createSecurityEventKey(prefix) {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function readLocalSecurityState(attemptId) {
  if (!attemptId) return null;
  try {
    const raw = window.localStorage.getItem(getSecurityStateStorageKey(attemptId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeLocalSecurityState(attemptId, stateObj) {
  if (!attemptId) return;
  try {
    window.localStorage.setItem(getSecurityStateStorageKey(attemptId), JSON.stringify(stateObj));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function readLocalSecurityQueue(attemptId) {
  if (!attemptId) return [];
  try {
    const raw = window.localStorage.getItem(getSecurityQueueStorageKey(attemptId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function writeLocalSecurityQueue(attemptId, events) {
  if (!attemptId) return;
  try {
    if (!events || events.length === 0) {
      window.localStorage.removeItem(getSecurityQueueStorageKey(attemptId));
    } else {
      window.localStorage.setItem(getSecurityQueueStorageKey(attemptId), JSON.stringify(events));
    }
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function enqueueLocalSecurityEvent(attemptId, eventEntry) {
  if (!attemptId || !eventEntry?.event_key) return [];
  const queue = readLocalSecurityQueue(attemptId);
  if (!queue.some((q) => q.event_key === eventEntry.event_key)) {
    queue.push(eventEntry);
    writeLocalSecurityQueue(attemptId, queue);
  }
  return queue;
}

/**
 * Reports repeated login failures cleanly to the backend security alert system
 * without exposing passwords or altering auth semantics.
 */
export async function reportAuthFailureIncident({ identifier, portal = 'student', details = {} }) {
  if (!supabase) return null;
  const cleanId = String(identifier || 'unknown').trim().toLowerCase().slice(0, 120);
  try {
    const { data } = await supabase.rpc('report_auth_security_incident', {
      p_identifier_hint: cleanId || 'unknown',
      p_portal_type: portal === 'admin' ? 'admin' : 'student',
      p_incident_type: 'failed_login',
      p_details: details || {},
    });
    return data || null;
  } catch {
    // Never disrupt login UI if migration 016 is pending or offline
    return null;
  }
}

export const SecurityAuditLogger = {
  createEventKey: createSecurityEventKey,
  readLocalState: readLocalSecurityState,
  writeLocalState: writeLocalSecurityState,
  readLocalQueue: readLocalSecurityQueue,
  writeLocalQueue: writeLocalSecurityQueue,
  enqueueEvent: enqueueLocalSecurityEvent,
  sendSingleEvent: recordExamSecurityEvent,
  syncBatchEvents: syncExamSecurityEvents,
  reportAuthFailureIncident,
};
