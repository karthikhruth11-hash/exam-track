/**
 * Server-side AI Security Behavioral Analyzer (Phase 2).
 * Evaluates attempt security event timelines using deterministic risk scoring
 * optionally enriched by AI advisory commentary for administrators.
 *
 * Strictly advisory: NEVER accuses candidates or terminates exams automatically
 * based solely on AI heuristics; deterministic thresholds remain authoritative.
 */
import { generateStructuredJson, getAvailableAiProviders } from './aiProviderClient.mjs';
import { requireStaffCaller } from './supabaseAuthClient.mjs';

export function computeDeterministicRiskAssessment({ session = {}, events = [] } = {}) {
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

  const flags = [];
  let score = 0;

  if (isTerminated || tabCount > maxTab || fsCount > maxFs) {
    score = 100;
    flags.push(`Confirmed policy threshold exceeded (${session.termination_reason || 'Security Limit Exceeded'}).`);
  } else {
    score += tabCount * 28;
    score += fsCount * 24;
    score += tamperCount * 35;
    score += concurrentCount * 32;
    score += devtoolsCount * 20;
    score += Math.min(24, shortcutOrClipboard * 5);
    score += refreshCount >= 3 ? Math.min(18, (refreshCount - 1) * 6) : 0;
    score = Math.max(0, Math.min(95, score));
  }

  if (tabCount > 0) flags.push(`${tabCount}/${maxTab} tab/focus switch strike(s)`);
  if (fsCount > 0) flags.push(`${fsCount}/${maxFs} fullscreen exit strike(s)`);
  if (concurrentCount > 0) flags.push(`${concurrentCount} blocked concurrent/duplicate session access attempt(s)`);
  if (tamperCount > 0) flags.push(`${tamperCount} potential anti-tampering trigger(s)`);
  if (devtoolsCount > 0) flags.push(`${devtoolsCount} developer tools heuristic alert(s)`);
  if (shortcutOrClipboard >= 2) flags.push(`${shortcutOrClipboard} blocked shortcut/clipboard/navigation interaction(s)`);
  if (refreshCount >= 3) flags.push(`${refreshCount} repeated page refreshes`);

  let riskLevel = 'LOW';
  if (isTerminated || tabCount > maxTab || fsCount > maxFs) {
    riskLevel = 'CRITICAL';
  } else if (score >= 55 || tabCount >= maxTab || fsCount >= maxFs || tamperCount > 0 || concurrentCount > 0) {
    riskLevel = 'HIGH';
  } else if (score >= 22 || tabCount === 1 || fsCount === 1 || shortcutOrClipboard >= 3 || refreshCount >= 3) {
    riskLevel = 'MEDIUM';
  }

  // Explicitly clarify ordinary network interruptions are NOT cheating strikes
  const networkNote =
    networkDropCount > 0
      ? ` Observed ${networkDropCount} transient network disconnection event(s) (non-punitive recovery).`
      : '';

  const rationale =
    flags.length > 0
      ? `Advisory Assessment (${riskLevel} RISK): ${flags.join('; ')}.${networkNote}`
      : `Normal examination pattern observed (${safeEvents.length} logged audit event(s)).${networkNote}`;

  return {
    riskLevel,
    riskScore: score,
    flags,
    networkDropCount,
    rationale: rationale.trim(),
    advisoryOnly: true,
  };
}

export async function handleAiSecurityAnalyzerRequest({ rest, env, body }) {
  await requireStaffCaller(rest);

  const attemptId = String(body?.attemptId || '').trim();
  if (!attemptId) {
    throw new Error('attemptId is required for behavioral security analysis.');
  }

  const sessions = await rest.select(
    `exam_security_sessions?attempt_id=eq.${encodeURIComponent(attemptId)}`,
  );
  const session = sessions?.[0];
  if (!session) {
    throw new Error('Security session record not found for this attempt.');
  }

  const events = await rest.select(
    `exam_security_events?attempt_id=eq.${encodeURIComponent(attemptId)}&order=occurred_at.asc`,
  );

  const deterministic = computeDeterministicRiskAssessment({ session, events });
  let summary = deterministic.rationale;
  let aiProviderUsed = 'deterministic_engine';

  const { providers } = getAvailableAiProviders(env);
  if (providers.length > 0 && body?.includeAiNarrative !== false) {
    try {
      const anonymizedTimeline = (events || [])
        .slice(0, 60)
        .map((e) => `${e.event_type} (warn=${e.warning_number || 0})`)
        .join(', ');

      const aiResp = await generateStructuredJson({
        env,
        temperature: 0.2,
        systemPrompt: `You are an examination security analyst assisting a college exam administrator.
Analyze anonymized behavioral metrics for an exam attempt.
Rules:
- NEVER recommend auto-accusing a candidate or auto-terminating outside deterministic rules.
- Treat network disconnections as benign unless paired with severe repeated tampering.
- Return strictly JSON: { "advisory_summary": "Concise 2-sentence factual summary of the security pattern and whether manual proctor review is recommended." }`,
        userPrompt: `Deterministic Risk Tier: ${deterministic.riskLevel} (score ${deterministic.riskScore}/100)
Metrics: tabSwitches=${session.tab_violation_count}/${session.max_tab_violations}, fullscreenExits=${session.fullscreen_violation_count}/${session.max_fullscreen_violations}, tamperFlags=${session.tamper_attempt_count}, concurrentBlocks=${session.concurrent_block_count}, networkDrops=${session.network_interruptions_count}, terminated=${session.is_terminated}
Flags: ${deterministic.flags.join('; ') || 'None'}
Chronological Event Sequence: ${anonymizedTimeline || 'Clean session'}`,
      });

      const note = String(aiResp?.data?.advisory_summary || '').trim();
      if (note.length >= 15) {
        summary = `${note} [${deterministic.riskLevel} RISK · Score ${deterministic.riskScore}/100]`;
        aiProviderUsed = aiResp.provider || 'ai_advisory';
      }
    } catch {
      // Retain deterministic assessment cleanly if AI provider quota/network is unavailable
    }
  }

  // Persist advisory classification back onto exam_security_sessions via audited staff RPC
  await rest.rpc('admin_save_attempt_ai_risk', {
    p_attempt_id: attemptId,
    p_risk_level: deterministic.riskLevel,
    p_risk_score: deterministic.riskScore,
    p_summary: summary,
  });

  return {
    attemptId,
    riskLevel: deterministic.riskLevel,
    riskScore: deterministic.riskScore,
    summary,
    flags: deterministic.flags,
    provider: aiProviderUsed,
    advisoryOnly: true,
  };
}
