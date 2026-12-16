import { supabase } from '@/lib/supabaseClient';
import {
  fetchAdminAttemptSecurityEvents,
  fetchAdminSecurityMonitorRows,
  fetchAdminSecurityOverview,
  fetchExamSecurityPolicy,
  isMissingSecurityMigrationError,
  saveAdminExamSecurityPolicy,
} from '@/services/examSecurityService';

function ensureSupabaseClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

/**
 * Fetches Phase 2 Security Intelligence Summary with graceful Phase 1 fallback.
 */
export async function fetchSecurityIntelligenceSummary(examScheduleId = null) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_security_intelligence_summary', {
    p_exam_schedule_id: examScheduleId || null,
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return fetchAdminSecurityOverview(examScheduleId);
    }
    throw new Error(error.message || 'Unable to load security intelligence summary.');
  }

  return data || {};
}

/**
 * Fetches V2 Candidate Security Monitor Rows (including AI Risk, Network Drops, & Tamper counts)
 * with seamless fallback to Phase 1 rows if Migration 016 is pending.
 */
export async function fetchSecurityMonitorRowsV2({
  examScheduleId = null,
  statusFilter = 'all',
  search = '',
} = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_security_monitor_rows_v2', {
    p_exam_schedule_id: examScheduleId || null,
    p_status_filter: statusFilter || 'all',
    p_search: search || null,
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return fetchAdminSecurityMonitorRows({ examScheduleId, statusFilter, search });
    }
    throw new Error(error.message || 'Unable to load security monitor rows.');
  }

  return data || [];
}

/**
 * Fetches live deduplicated Administrative Security Alerts.
 */
export async function fetchSecurityAlerts({ status = 'all', limit = 40 } = {}) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_get_security_alerts', {
    p_status: status || 'all',
    p_limit: Number(limit || 40),
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return { alerts: [], phase2Missing: true };
    }
    throw new Error(error.message || 'Unable to load security alerts.');
  }

  return { alerts: data || [], phase2Missing: false };
}

/**
 * Marks a security alert as acknowledged or resolved by staff.
 */
export async function acknowledgeSecurityAlert({ alertId, status = 'acknowledged' }) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_acknowledge_security_alert', {
    p_alert_id: alertId,
    p_status: status,
  });

  if (error) {
    throw new Error(error.message || 'Unable to update security alert status.');
  }

  return data;
}

/**
 * Saves extended Phase 2 Security Policy configuration (falling back to Phase 1 RPC if 016 is pending).
 */
export async function saveAdminExamSecurityPolicyV2(policyInput) {
  const client = ensureSupabaseClient();
  const {
    examScheduleId,
    maxTabViolations = 2,
    maxFullscreenViolations = 2,
    requireFullscreen = true,
    enableDevtoolsGuard = true,
    allowNavigationRestrictions = true,
    allowClipboardRestrictions = true,
    sessionIdleTimeoutMinutes = 15,
    networkGracePeriodSeconds = 120,
    autoSubmitOnViolation = true,
    suspiciousActivityThreshold = 4,
    retentionDays = 180,
  } = policyInput || {};

  const { data, error } = await client.rpc('admin_upsert_exam_security_policy_v2', {
    p_exam_schedule_id: examScheduleId,
    p_max_tab_violations: Number(maxTabViolations),
    p_max_fullscreen_violations: Number(maxFullscreenViolations),
    p_require_fullscreen: Boolean(requireFullscreen),
    p_enable_devtools_guard: Boolean(enableDevtoolsGuard),
    p_allow_navigation_restrictions: Boolean(allowNavigationRestrictions),
    p_allow_clipboard_restrictions: Boolean(allowClipboardRestrictions),
    p_session_idle_timeout_minutes: Number(sessionIdleTimeoutMinutes),
    p_network_grace_period_seconds: Number(networkGracePeriodSeconds),
    p_auto_submit_on_violation: Boolean(autoSubmitOnViolation),
    p_suspicious_activity_threshold: Number(suspiciousActivityThreshold),
    p_retention_days: Number(retentionDays),
  });

  if (error) {
    if (isMissingSecurityMigrationError(error)) {
      return saveAdminExamSecurityPolicy({
        examScheduleId,
        maxTabViolations,
        maxFullscreenViolations,
        requireFullscreen,
        enableDevtoolsGuard,
      });
    }
    throw new Error(error.message || 'Unable to save examination security policy.');
  }

  return data;
}

/**
 * Executes the configured audit log retention policy (Admin only).
 */
export async function applySecurityRetentionPolicy(examScheduleId = null) {
  const client = ensureSupabaseClient();
  const { data, error } = await client.rpc('admin_apply_security_retention', {
    p_exam_schedule_id: examScheduleId || null,
  });

  if (error) {
    throw new Error(error.message || 'Unable to apply security log retention cleanup.');
  }

  return Number(data ?? 0);
}

export const AdminSecurityMonitor = {
  fetchIntelligenceSummary: fetchSecurityIntelligenceSummary,
  fetchMonitorRows: fetchSecurityMonitorRowsV2,
  fetchAttemptEvents: fetchAdminAttemptSecurityEvents,
  fetchPolicy: fetchExamSecurityPolicy,
  savePolicyV2: saveAdminExamSecurityPolicyV2,
  fetchAlerts: fetchSecurityAlerts,
  acknowledgeAlert: acknowledgeSecurityAlert,
  applyRetentionPolicy: applySecurityRetentionPolicy,
};
