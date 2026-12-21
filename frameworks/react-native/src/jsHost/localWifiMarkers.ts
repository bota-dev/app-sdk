import type { JsHostContext, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';

export function checkLocalWifiMarkers(core: Pick<RawJsCoreFactory, 'codec'>, value: unknown, context: JsHostContext): number {
  const version = value instanceof Uint8Array
    ? core.codec('localWifiTransfer', { op: 'MarkerCapability', bytes: Array.from(value) })
    : null;
  if (typeof version !== 'number') {
    throw new BotaJsHostError('BOTA_UPLOAD_WIFI_MARKERS_UNSUPPORTED', context.operation);
  }
  return version;
}
