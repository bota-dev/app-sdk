import type { BotaJsHostPorts, JsHostCandidate, JsWorkflowOptions, RawJsCoreFactory } from './contracts';

export function isForeground(ports: BotaJsHostPorts): boolean {
  try { return ports.lifecycle?.current() === 'foreground'; }
  catch { return false; }
}

/** A single foreground scan may end early. Rust still owns selection, GATT
 * verification and the original upper bound. Never synthesize an exact ID. */
export function observeForegroundProbe(
  ports: BotaJsHostPorts, core: RawJsCoreFactory, hint: NonNullable<JsWorkflowOptions['foregroundProbe']>,
  finishScan: () => void,
) {
  let candidateId: string | undefined;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let evidence: { name: string; address: string } | undefined;
  const close = () => {
    closed = true;
    if (pending !== undefined) clearTimeout(pending);
  };
  const visibility = ports.lifecycle?.observe(state => { if (state !== 'foreground') close(); });
  if (!visibility) return undefined;
  return {
    observe(candidate: JsHostCandidate) {
      if (closed) return;
      const { peripheral_id: id, name, advertised_address: address } = candidate;
      // Any competing Bota or saved display name could win Rust's normal
      // RSSI ordering. Do not shorten a scan containing multiple candidates.
      if (!name || (!name.startsWith('Bota') && name !== hint.storedName)) {
        if (candidateId === id && pending !== undefined) close();
        return;
      }
      if (candidateId !== undefined && candidateId !== id) { close(); return; }
      candidateId = id;
      if (evidence) {
        if (name !== evidence.name || address !== evidence.address) close();
        return;
      }
      const metadata = ports.ble.advertisementMetadata?.(id);
      if (!metadata?.deviceType || !metadata.serialSuffix || !address) return;
      const plan = core.codec('planForegroundProbe', { ...hint, name, address,
        model: metadata.deviceType, suffix: metadata.serialSuffix }) as { observationMs: number | null };
      if (plan.observationMs === null || !Number.isSafeInteger(plan.observationMs) || plan.observationMs <= 0) {
        close();
        return;
      }
      evidence = { name, address };
      pending = setTimeout(() => {
        if (!closed && isForeground(ports)) finishScan();
        close();
      }, plan.observationMs);
    },
    close,
    async remove() {
      close();
      try { await visibility.remove(); } catch { /* Optional visibility observation is already inert. */ }
    },
  };
}
