import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyRestrictedShortcut,
  createInitialSecurityState,
  evaluateSecurityTransition,
  mapServerSecurityState,
  SECURITY_MESSAGES,
  TERMINATION_REASONS,
} from '../src/utils/examSecurityProtocol.js';

function runSecurityProtocolTests() {
  // 1. Three-Stage Tab-Switching Protocol: 1st warn, 2nd final warning, 3rd auto-terminate
  let state = createInitialSecurityState();
  let lastStrikeMs = 0;

  const t1 = evaluateSecurityTransition(state, {
    eventType: 'tab_switch',
    nowMs: 10000,
    lastTabStrikeMs: lastStrikeMs,
  });
  assert.equal(t1.accepted, true);
  assert.equal(t1.shouldTerminate, false);
  assert.equal(t1.nextState.tabViolationCount, 1);
  assert.equal(t1.nextState.warningStage, 1);
  assert.equal(t1.nextState.bannerMessage, SECURITY_MESSAGES.FIRST_ALERT);
  state = t1.nextState;
  lastStrikeMs = 10000;

  // 2. Rapid burst duplicate prevention (blur firing 50ms after visibilitychange must NOT double-count)
  const duplicateBurst = evaluateSecurityTransition(state, {
    eventType: 'window_blur',
    nowMs: 10050,
    lastTabStrikeMs: lastStrikeMs,
  });
  assert.equal(duplicateBurst.accepted, false);
  assert.equal(duplicateBurst.ignoredReason, 'burst_cooldown');
  assert.equal(duplicateBurst.nextState.tabViolationCount, 1);

  // 3. Second violation (window blur / browser minimize) -> Final Warning 2/2, still allowed to continue
  const t2 = evaluateSecurityTransition(state, {
    eventType: 'window_minimize',
    nowMs: 15000,
    lastTabStrikeMs: lastStrikeMs,
  });
  assert.equal(t2.accepted, true);
  assert.equal(t2.shouldTerminate, false);
  assert.equal(t2.nextState.tabViolationCount, 2);
  assert.equal(t2.nextState.warningStage, 2);
  assert.equal(t2.nextState.securityStatus, 'final_warning_2');
  assert.equal(t2.nextState.bannerMessage, SECURITY_MESSAGES.FINAL_WARNING);
  state = t2.nextState;
  lastStrikeMs = 15000;

  // 4. Third violation -> Immediate Automatic Examination Termination
  const t3 = evaluateSecurityTransition(state, {
    eventType: 'visibility_hidden',
    nowMs: 20000,
    lastTabStrikeMs: lastStrikeMs,
  });
  assert.equal(t3.accepted, true);
  assert.equal(t3.shouldTerminate, true);
  assert.equal(t3.terminationReason, TERMINATION_REASONS.TAB_SWITCH);
  assert.equal(t3.nextState.tabViolationCount, 3);
  assert.equal(t3.nextState.isTerminated, true);
  assert.equal(t3.nextState.securityStatus, 'terminated');
  assert.equal(t3.nextState.bannerMessage, SECURITY_MESSAGES.TERMINATED);
  state = t3.nextState;

  // 5. Post-termination events must be locked & rejected
  const postTerm = evaluateSecurityTransition(state, {
    eventType: 'tab_switch',
    nowMs: 30000,
    lastTabStrikeMs: 20000,
  });
  assert.equal(postTerm.accepted, false);
  assert.equal(postTerm.ignoredReason, 'already_terminated');

  // 6. Configurable Fullscreen Violation Threshold
  let fsState = createInitialSecurityState({ maxFullscreenViolations: 1 });
  const fs1 = evaluateSecurityTransition(fsState, { eventType: 'fullscreen_exit', nowMs: 10000 });
  assert.equal(fs1.accepted, true);
  assert.equal(fs1.shouldTerminate, false);
  assert.equal(fs1.nextState.fullscreenViolationCount, 1);
  fsState = fs1.nextState;

  const fs2 = evaluateSecurityTransition(fsState, { eventType: 'fullscreen_exit', nowMs: 15000 });
  assert.equal(fs2.accepted, true);
  assert.equal(fs2.shouldTerminate, true);
  assert.equal(fs2.terminationReason, TERMINATION_REASONS.FULLSCREEN_EXIT);
  assert.equal(fs2.nextState.isTerminated, true);

  // 7. Page refresh & network reconnection reconciliation NEVER resets counts
  const serverRow = {
    session_id: 'sec-1',
    max_tab_violations: 2,
    max_fullscreen_violations: 2,
    tab_violation_count: 1,
    fullscreen_violation_count: 0,
    total_violation_count: 2,
    warning_stage: 1,
    security_status: 'warned_1',
    is_terminated: false,
  };
  const offlineLocal = {
    tabViolationCount: 2,
    warningStage: 2,
    totalViolationCount: 3,
  };
  const reconciled = mapServerSecurityState(serverRow, offlineLocal);
  assert.equal(reconciled.tabViolationCount, 2);
  assert.equal(reconciled.warningStage, 2);
  assert.equal(reconciled.bannerMessage, SECURITY_MESSAGES.FINAL_WARNING);

  // 8. Restricted shortcut blocker & accessible navigation keys allowance
  assert.equal(classifyRestrictedShortcut({ key: 'F12' })?.eventType, 'devtools_suspect');
  assert.equal(
    classifyRestrictedShortcut({ key: 'I', ctrlKey: true, shiftKey: true })?.eventType,
    'devtools_suspect',
  );
  assert.equal(classifyRestrictedShortcut({ key: 'c', ctrlKey: true })?.eventType, 'clipboard_attempt');
  assert.equal(classifyRestrictedShortcut({ key: 'r', ctrlKey: true })?.eventType, 'restricted_shortcut');
  assert.equal(classifyRestrictedShortcut({ key: 'F5' })?.eventType, 'restricted_shortcut');
  assert.equal(classifyRestrictedShortcut({ key: 'Tab' }), null);
  assert.equal(classifyRestrictedShortcut({ key: 'ArrowDown' }), null);
  assert.equal(classifyRestrictedShortcut({ key: 'Enter' }), null);

  // 9. Verify SQL Migration 015 RLS, Deduplication & Audit Protections
  const sqlPath = path.join(
    process.cwd(),
    'supabase',
    'migrations',
    '015_dynamic_exam_security_protocol.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.match(sql, /ALTER TABLE public\.exam_security_policies ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /ALTER TABLE public\.exam_security_sessions ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /ALTER TABLE public\.exam_security_events ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /CONSTRAINT uq_exam_security_event_key UNIQUE \(attempt_id, event_key\)/i);
  assert.match(sql, /Exceeded Maximum Tab-Switching Violations/);
  assert.match(sql, /Exceeded Maximum Fullscreen Exit Violations/);
  assert.match(sql, /exam_security_terminated/);

  // 10. Offline queue accumulation, refresh persistence & idempotent replay on reconnect
  const offlineEvents = [];
  const appliedKeys = new Set();
  let offlineState = createInitialSecurityState();
  let lastOfflineStrikeMs = 0;

  for (const [ts, evType] of [
    [1000, 'tab_switch'],
    [1025, 'window_blur'], // rapid simultaneous blur -> suppressed cleanly
    [5000, 'window_blur'],
    [9000, 'tab_switch'], // 3rd violation while offline
  ]) {
    const res = evaluateSecurityTransition(offlineState, {
      eventType: evType,
      nowMs: ts,
      lastTabStrikeMs: lastOfflineStrikeMs,
    });
    if (res.accepted) {
      if (['tab_switch', 'window_blur', 'visibility_hidden', 'window_minimize'].includes(evType)) {
        lastOfflineStrikeMs = ts;
      }
      offlineState = res.nextState;
      offlineEvents.push({
        event_type: evType,
        event_key: `${evType}_${ts}`,
      });
    }
  }

  assert.equal(offlineEvents.length, 3);
  assert.equal(offlineState.isTerminated, true);
  assert.equal(offlineState.terminationReason, TERMINATION_REASONS.TAB_SWITCH);

  // Replaying identical queued events twice across flaky reconnects must stay idempotent
  let replayedState = createInitialSecurityState();
  for (const ev of [...offlineEvents, ...offlineEvents]) {
    if (appliedKeys.has(ev.event_key)) continue;
    appliedKeys.add(ev.event_key);
    const step = evaluateSecurityTransition(replayedState, {
      eventType: ev.event_type,
      nowMs: 10000 + appliedKeys.size * 3000,
      lastTabStrikeMs: 10000 + (appliedKeys.size - 1) * 3000,
    });
    if (step.accepted) replayedState = step.nextState;
  }
  assert.equal(appliedKeys.size, 3);
  assert.equal(replayedState.tabViolationCount, 3);
  assert.equal(replayedState.isTerminated, true);

  console.log('Dynamic Exam Security Verification Tests: ALL 10 SUITES PASSED.');
}

runSecurityProtocolTests();
