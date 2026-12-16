/**
 * Advisory AI Behavioral Security Classification Module.
 * Supports administrators by classifying patterns into LOW, MEDIUM, HIGH, or CRITICAL RISK
 * without ever automatically accusing or terminating outside deterministic policy rules.
 */

export function classifyAttemptRiskDeterministically({ session = {}, events = [] } = {}) {
  const safeEvents = Array.isArray(events) ? events : [];
  const tabCount = Number(session.tab_violation_count ?? 0);
  const maxTab = Math.max(1, Number(session.max_tab_violations ?? 2));
  const fsCount = Number(session.fullscreen_violation_count ?? 0);
  const maxFs = Math.max(1, Number(session.max_fullscreen_violations ?? 2));
  const tamperCount = Number(session.tamper_attempt_count ?? 0);
  const concurrentCount = Number(session.concurrent_block_count ?? 0);
  const isTerminated = Boolean(session.is_terminated);

  let shortcutOrClipboard = 0;
  let refreshCount = 0;
  let networkDropCount = 0;
  let devtoolsCount = 0;

  for (const ev of safeEvents) {
    const t = String(ev?.event_type || '');
    if (['restricted_shortcut', 'clipboard_attempt', 'context_menu_attempt', 'navigation_attempt'].includes(t)) {
      shortcutOrClipboard += 1;
    } else if (t === 'page_refresh_resume') {
      refreshCount += 1;
    } else if (t === 'network_disconnected') {
      networkDropCount += 1;
    } else if (t === 'devtools_suspect') {
      devtoolsCount += 1;
    }
  }

  let score;
  const reasons = [];

  if (isTerminated || tabCount > maxTab || fsCount > maxFs) {
    score = 100;
    reasons.push(`Confirmed threshold violation (${session.termination_reason || 'Security limit exceeded'}).`);
  } else {
    score = Math.min(
      95,
      tabCount * 28 +
        fsCount * 24 +
        tamperCount * 35 +
        concurrentCount * 32 +
        devtoolsCount * 20 +
        Math.min(24, shortcutOrClipboard * 5) +
        (refreshCount >= 3 ? Math.min(18, (refreshCount - 1) * 6) : 0),
    );
  }

  if (tabCount > 0) reasons.push(`${tabCount}/${maxTab} tab/window switches`);
  if (fsCount > 0) reasons.push(`${fsCount}/${maxFs} fullscreen exits`);
  if (concurrentCount > 0) reasons.push(`${concurrentCount} duplicate/concurrent session attempt(s)`);
  if (tamperCount > 0) reasons.push(`${tamperCount} tampering attempt(s)`);
  if (devtoolsCount > 0) reasons.push(`${devtoolsCount} developer tools alert(s)`);
  if (shortcutOrClipboard >= 2) reasons.push(`${shortcutOrClipboard} blocked shortcut/clipboard events`);

  let riskLevel = 'LOW';
  if (isTerminated || tabCount > maxTab || fsCount > maxFs) {
    riskLevel = 'CRITICAL';
  } else if (score >= 55 || tabCount >= maxTab || fsCount >= maxFs || tamperCount > 0 || concurrentCount > 0) {
    riskLevel = 'HIGH';
  } else if (score >= 22 || tabCount === 1 || fsCount === 1 || shortcutOrClipboard >= 3 || refreshCount >= 3) {
    riskLevel = 'MEDIUM';
  }

  const networkNote =
    networkDropCount > 0
      ? ` Recorded ${networkDropCount} ordinary network interruption(s) (non-punitive).`
      : '';

  return {
    riskLevel,
    riskScore: score,
    summary:
      reasons.length > 0
        ? `Advisory Classification (${riskLevel} RISK): ${reasons.join('; ')}.${networkNote}`
        : `Normal examination activity (${safeEvents.length} logged event(s)).${networkNote}`,
    advisoryOnly: true,
    autoTerminateTriggered: false,
  };
}

export const AIActivityAnalyzer = {
  classifyLocally: classifyAttemptRiskDeterministically,
};
