export { SecurityPolicyEngine, DEFAULT_ENTERPRISE_POLICY, normalizeSecurityPolicy, evaluatePolicyTransition } from './SecurityPolicyEngine';
export { TabSwitchDetector, attachTabSwitchDetector } from './TabSwitchDetector';
export {
  SessionProtectionService,
  getOrCreateTabSessionToken,
  buildMinimalDeviceSignature,
  inspectDeviceAndBrowserCapabilities,
  attachDuplicateTabMonitor,
  verifySessionWithServer,
} from './SessionProtectionService';
export {
  AntiTamperingService,
  detectClockManipulation,
  attachAntiTamperingGuards,
} from './AntiTamperingService';
export {
  NetworkMonitoringService,
  evaluateNetworkRecoveryWindow,
  attachNetworkMonitor,
} from './NetworkMonitoringService';
export {
  QuestionIntegrityService,
  validateSanitizedExamPayload,
  verifyAuthorizedQuestionAccess,
} from './QuestionIntegrityService';
export {
  SecurityAuditLogger,
  createSecurityEventKey,
  readLocalSecurityState,
  writeLocalSecurityState,
  readLocalSecurityQueue,
  writeLocalSecurityQueue,
  enqueueLocalSecurityEvent,
  reportAuthFailureIncident,
} from './SecurityAuditLogger';
export { ExamSecurityEngine, executeSecurityResponsePipeline, mapPendingAnswersArray } from './ExamSecurityEngine';
export {
  AdminSecurityMonitor,
  fetchSecurityIntelligenceSummary,
  fetchSecurityMonitorRowsV2,
  fetchSecurityAlerts,
  acknowledgeSecurityAlert,
  saveAdminExamSecurityPolicyV2,
  applySecurityRetentionPolicy,
} from './AdminSecurityMonitor';
export {
  AIActivityAnalyzer,
  classifyAttemptRiskDeterministically,
} from './AIActivityAnalyzer';
