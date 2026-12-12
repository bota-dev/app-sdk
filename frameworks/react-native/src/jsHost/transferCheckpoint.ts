import type { JsHostContext, JsPersistencePort, JsValue, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';

type Fields = { readonly [key: string]: JsValue };
const conflict = (): never => { throw new BotaJsHostError('BOTA_UPLOAD_IDENTITY_CONFLICT', 'TransferRecording'); };
function fields(value: JsValue | undefined): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : conflict();
}

export interface SavedTransfer {
  transport: 'ble' | 'local_wifi';
  checkpoint: Fields;
  journal: Fields;
  native: JsValue | null;
  staleKey?: string;
}

/** Both transports open the same immutable, scoped file. During a BLE to WiFi
 * commit the replacement is durable before we retire the BLE journal. */
export async function readTransferCheckpoint(core: Pick<RawJsCoreFactory, 'codec'>,
  persistence: JsPersistencePort, local: JsValue, context: JsHostContext): Promise<SavedTransfer | undefined> {
  const scope = fields(local).scope;
  if (scope !== persistence.namespace) return conflict();
  const identity = fields(core.codec('encryptedUploadV2LocalIdentity', local));
  const key = 'encrypted-upload-v2/' + identity.journalKey;
  const ble = await persistence.load(key, context);
  const wifi = await persistence.load(key + '/local-wifi', context);
  if (scope !== persistence.namespace || context.signal.aborted) {
    throw new BotaJsHostError('operation_cancelled', context.operation);
  }
  let previous: SavedTransfer | undefined;
  if (ble !== null) {
    const native = core.codec('nativeEncryptedUploadV2Checkpoint', { ...fields(local), journal: ble });
    if (!native) return conflict();
    const journal = fields(ble);
    previous = { transport: 'ble', journal, checkpoint: fields(journal.checkpoint), native };
  }
  if (wifi === null) return previous;
  const journal = fields(wifi);
  if (journal.scope !== scope || typeof journal.sinkId !== 'string' || !journal.sinkId) return conflict();
  const checkpoint = fields(journal.checkpoint);
  if (previous) {
    const older = previous.checkpoint.owner_revision;
    const newer = checkpoint.owner_revision;
    if (typeof older !== 'number' || typeof newer !== 'number' || !Number.isSafeInteger(newer) || newer <= older) return conflict();
  }
  return { transport: 'local_wifi', journal, checkpoint, native: null, ...(previous ? { staleKey: key } : {}) };
}

export interface TransferOwner {
  transport: 'ble' | 'local_wifi';
  published: boolean;
  previousOwner?: { sessionId: string; ownerRevision: number };
}

/** A hint for radio admission only. Resume still verifies the actual file and its digest. */
export function checkpointCoversRecording(saved: SavedTransfer | undefined, length: JsValue | undefined): boolean {
  return typeof length === 'string' && saved?.checkpoint.next_ciphertext_offset === length;
}

/** Decide before starting the workflow so the caller gets the actionable
 * consent error. The receiver still verifies the file and enforces consent. */
export function useWifiForTransfer(requestedWifi: boolean, owner: TransferOwner | undefined,
  saved: SavedTransfer | undefined, length: string): boolean {
  if (!owner) return requestedWifi;
  const wifi = owner.transport === 'local_wifi';
  if (wifi !== requestedWifi && !owner.published) return conflict();
  if (wifi && !requestedWifi && !checkpointCoversRecording(saved, length)) {
    throw new BotaJsHostError('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED', 'TransferRecording');
  }
  return wifi;
}

/** Only the managed provider, after authenticating the successor, supplies
 * this parent. Rust checks both ends again against the actual checkpoint. */
export function handoffProof(owner: TransferOwner | undefined, request: JsValue): JsValue {
  const prior = owner?.previousOwner;
  if (!prior || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(prior.sessionId)) return conflict();
  const target = fields(request);
  return {
    previous_upload_session_uuid: prior.sessionId.replace(/-/g, '').match(/../g)!.map(pair => parseInt(pair, 16)),
    previous_owner_revision: prior.ownerRevision,
    upload_session_uuid: target.upload_session_uuid!,
    owner_revision: target.owner_revision!,
  };
}

export function canonical(value: JsValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function retireCheckpoint(store: JsPersistencePort, key: string, context: JsHostContext): Promise<void> {
  await store.remove(key, context);
  if (await store.load(key, context) !== null) {
    throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
  }
}
