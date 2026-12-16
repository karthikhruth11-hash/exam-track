import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ENTERPRISE_POLICY,
  evaluatePolicyTransition,
  normalizeSecurityPolicy,
} from '../src/security/SecurityPolicyEngine.js';
import { detectClockManipulation } from '../src/security/AntiTamperingService.js';
import { evaluateNetworkRecoveryWindow } from '../src/security/NetworkMonitoringService.js';
import {
  validateSanitizedExamPayload,
  verifyAuthorizedQuestionAccess,
} from '../src/security/QuestionIntegrityService.js';
import { classifyAttemptRiskDeterministically } from '../src/security/AIActivityAnalyzer.js';
import { computeDeterministicRiskAssessment } from '../supabase/functions/_shared/aiSecurityAnalyzerWorkflow.mjs';
import { createInitialSecurityState } from '../src/utils/examSecurityProtocol.js';

async function runPhase2EnterpriseSecurityTests() {
  // 1. Centralized Policy Engine normalization & clamping
  const pol = normalizeSecurityPolicy({
    max_tab_violations: 2,
    max_fullscreen_violations: 99,
    session_idle_timeout_minutes: 1,
    network_grace_period_seconds: 5,
    retention_days: 10,
  });
  assert.equal(pol.maxTabViolations, 2);
  assert.equal(pol.maxFullscreenViolations, 10);
  assert.equal(pol.sessionIdleTimeoutMinutes, 2);
  assert.equal(pol.networkGracePeriodSeconds, 15);
  assert.equal(pol.retentionDays, 30);

  // Respects autoSubmitOnViolation = false override if configured by admin
  let nonAutoState = createInitialSecurityState({ maxTabViolations: 2, tabViolationCount: 2 });
  const overridden = evaluatePolicyTransition(nonAutoState, {
    eventType: 'tab_switch',
    nowMs: 10000,
    lastTabStrikeMs: 1000,
    policy: { ...DEFAULT_ENTERPRISE_POLICY, autoSubmitOnViolation: false },
  });
  assert.equal(overridden.shouldTerminate, false);
  assert.equal(overridden.nextState.isTerminated, false);

  // 2. Clock Manipulation Tampering Detection (never breaks legitimate slight drift)
  const normalClock = detectClockManipulation({
    serverNowIso: '2026-12-15T10:00:00.000Z',
    previousOffsetMs: 1200,
    localNowMs: new Date('2026-12-15T09:59:59.000Z').getTime(),
  });
  assert.equal(normalClock.tampered, false);

  const forwardTamper = detectClockManipulation({
    serverNowIso: '2026-12-15T10:00:00.000Z',
    previousOffsetMs: 0,
    localNowMs: new Date('2026-12-15T10:15:00.000Z').getTime(), // client shifted clock +15m forward
  });
  assert.equal(forwardTamper.tampered, true);
  assert.ok(forwardTamper.jumpMs >= 600000);

  // 3. Network Disconnection Grace Period & Non-Punitive Guarantee
  const gracefulReconnect = evaluateNetworkRecoveryWindow({
    disconnectedAtMs: 100000,
    reconnectedAtMs: 155000,
    gracePeriodSeconds: 120,
  });
  assert.equal(gracefulReconnect.outageSeconds, 55);
  assert.equal(gracefulReconnect.withinGracePeriod, true);

  const longOutage = evaluateNetworkRecoveryWindow({
    disconnectedAtMs: 100000,
    reconnectedAtMs: 300000,
    gracePeriodSeconds: 120,
  });
  assert.equal(longOutage.withinGracePeriod, false);

  // Verify network_disconnected event does NOT increment cheating violation strikes
  const stateBeforeNet = createInitialSecurityState();
  const netEventStep = evaluatePolicyTransition(stateBeforeNet, {
    eventType: 'network_disconnected',
    nowMs: 5000,
  });
  assert.equal(netEventStep.accepted, true);
  assert.equal(netEventStep.shouldTerminate, false);
  assert.equal(netEventStep.nextState.tabViolationCount, 0);
  assert.equal(netEventStep.nextState.fullscreenViolationCount, 0);

  // 4. Question Integrity & Anti-Leak Validation
  const safePayload = validateSanitizedExamPayload({
    questions: [
      {
        question_id: 'q-1',
        question_text: 'What is 2 + 2?',
        options: [
          { option_key: 'B', display_label: 'A', text: '4' },
          { option_key: 'A', display_label: 'B', text: '3' },
          { option_key: 'D', display_label: 'C', text: '5' },
          { option_key: 'C', display_label: 'D', text: '6' },
        ],
      },
    ],
  });
  assert.equal(safePayload.valid, true);
  assert.equal(safePayload.leaksDetected, false);

  const leakedPayload = validateSanitizedExamPayload({
    questions: [
      {
        question_id: 'q-1',
        correct_option: 'B',
        options: [
          { option_key: 'A', display_label: 'A', text: '1' },
          { option_key: 'B', display_label: 'B', text: '2' },
          { option_key: 'C', display_label: 'C', text: '3' },
          { option_key: 'D', display_label: 'D', text: '4' },
        ],
      },
    ],
  });
  assert.equal(leakedPayload.valid, false);
  assert.equal(leakedPayload.leaksDetected, true);

  const validQAccess = await verifyAuthorizedQuestionAccess({
    attemptId: 'att-1',
    questionId: 'q-1',
    authorizedQuestionIds: safePayload.questionIds,
  });
  assert.equal(validQAccess.valid, true);

  const unauthorizedQAccess = await verifyAuthorizedQuestionAccess({
    attemptId: 'att-1',
    questionId: 'q-future-999',
    authorizedQuestionIds: safePayload.questionIds,
  });
  assert.equal(unauthorizedQAccess.valid, false);

  // 5. AIActivityAnalyzer & Server Deterministic Risk Tiers (LOW / MEDIUM / HIGH / CRITICAL)
  // Clean session + 3 transient network drops must remain LOW RISK
  const networkOnlyAssessment = classifyAttemptRiskDeterministically({
    session: { tab_violation_count: 0, fullscreen_violation_count: 0, is_terminated: false },
    events: [
      { event_type: 'network_disconnected' },
      { event_type: 'network_reconnected' },
      { event_type: 'network_disconnected' },
    ],
  });
  assert.equal(networkOnlyAssessment.riskLevel, 'LOW');
  assert.equal(networkOnlyAssessment.autoTerminateTriggered, false);
  assert.equal(networkOnlyAssessment.advisoryOnly, true);

  const serverMedium = computeDeterministicRiskAssessment({
    session: { tab_violation_count: 1, max_tab_violations: 2, fullscreen_violation_count: 0, is_terminated: false },
    events: [{ event_type: 'tab_switch' }, { event_type: 'clipboard_attempt' }],
  });
  assert.equal(serverMedium.riskLevel, 'MEDIUM');

  const serverHigh = computeDeterministicRiskAssessment({
    session: { tab_violation_count: 2, max_tab_violations: 2, tamper_attempt_count: 1, is_terminated: false },
    events: [{ event_type: 'tab_switch' }, { event_type: 'tab_switch' }, { event_type: 'tamper_detected' }],
  });
  assert.equal(serverHigh.riskLevel, 'HIGH');

  const serverCritical = computeDeterministicRiskAssessment({
    session: {
      tab_violation_count: 3,
      max_tab_violations: 2,
      is_terminated: true,
      termination_reason: 'Exceeded Maximum Tab-Switching Violations',
    },
    events: [{ event_type: 'exam_terminated' }],
  });
  assert.equal(serverCritical.riskLevel, 'CRITICAL');
  assert.equal(serverCritical.riskScore, 100);

  // 6. Verify SQL Migration 016 Phase 2 RLS, Immutability, Rate Limits & Safe UUID Generation
  const sql016Path = path.join(
    process.cwd(),
    'supabase',
    'migrations',
    '016_enterprise_exam_security_phase2.sql',
  );
  const sql016 = fs.readFileSync(sql016Path, 'utf8');
  assert.match(sql016, /ALTER TABLE public\.exam_security_alerts ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql016, /ALTER TABLE public\.exam_security_rate_limits ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql016, /ALTER TABLE public\.exam_auth_security_events ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql016, /BEFORE UPDATE OR DELETE ON public\.exam_security_events/i);
  assert.match(sql016, /_check_and_bump_rate_limit/i);
  assert.match(sql016, /student_verify_exam_session/i);
  assert.match(sql016, /student_verify_question_access/i);
  assert.match(sql016, /report_auth_security_incident/i);
  assert.doesNotMatch(sql016, /gen_random_bytes\s*\(/i, 'Use pg_catalog gen_random_uuid() cleanly across Supabase schemas');

  console.log('Enterprise Dynamic Exam Security Phase 2 Verification Tests: ALL 6 TEST SUITES PASSED.');
}

runPhase2EnterpriseSecurityTests();
