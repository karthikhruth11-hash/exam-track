/**
 * Resilient Network Connection & Recovery Monitoring Service.
 * Tracks connection loss/recovery duration against configurable grace periods,
 * coordinates local answer & security event synchronization on reconnect,
 * and ensures ordinary network interruptions are NEVER treated as cheating.
 */

export function evaluateNetworkRecoveryWindow({
  disconnectedAtMs,
  reconnectedAtMs = Date.now(),
  gracePeriodSeconds = 120,
} = {}) {
  if (!disconnectedAtMs) {
    return { outageMs: 0, outageSeconds: 0, withinGracePeriod: true };
  }
  const outageMs = Math.max(0, reconnectedAtMs - disconnectedAtMs);
  const outageSeconds = Math.round(outageMs / 1000);
  return {
    outageMs,
    outageSeconds,
    withinGracePeriod: outageSeconds <= Math.max(15, Number(gracePeriodSeconds || 120)),
  };
}

export function attachNetworkMonitor({
  gracePeriodSeconds = 120,
  onDisconnect,
  onReconnect,
} = {}) {
  let lastDisconnectMs = typeof navigator !== 'undefined' && !navigator.onLine ? Date.now() : null;

  const handleOffline = () => {
    lastDisconnectMs = Date.now();
    onDisconnect?.({
      occurredAtIso: new Date(lastDisconnectMs).toISOString(),
    });
  };

  const handleOnline = () => {
    const recovery = evaluateNetworkRecoveryWindow({
      disconnectedAtMs: lastDisconnectMs,
      reconnectedAtMs: Date.now(),
      gracePeriodSeconds,
    });
    lastDisconnectMs = null;
    onReconnect?.({
      ...recovery,
      reconnectedAtIso: new Date().toISOString(),
    });
  };

  window.addEventListener('offline', handleOffline);
  window.addEventListener('online', handleOnline);

  return () => {
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('online', handleOnline);
  };
}

export const NetworkMonitoringService = {
  evaluateRecoveryWindow: evaluateNetworkRecoveryWindow,
  attach: attachNetworkMonitor,
};
