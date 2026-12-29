import type { GattAddress, JsHostContext, JsPersistencePort, JsValue, RawJsCoreFactory } from './contracts';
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
  priorBle?: SavedTransfer;
}

/** Both transports open the same scoped file. Wi-Fi owns partial downloads
 * until a peer-approved BLE replacement has been written and read back. */
export async function readTransferCheckpoint(core: Pick<RawJsCoreFactory, 'codec'>,
  persistence: JsPersistencePort, local: JsValue, context: JsHostContext,
  finishHandoff = false): Promise<SavedTransfer | undefined> {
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
    const bleOwner = previous.checkpoint.owner_revision;
    const wifiOwner = checkpoint.owner_revision;
    if (typeof bleOwner !== 'number' || typeof wifiOwner !== 'number' || !Number.isSafeInteger(wifiOwner) || wifiOwner <= 0) return conflict();
    if (bleOwner >= wifiOwner) {
      // A crash can separate BLE readback from Wi-Fi retirement. Only the
      // exact staged journal proves which replacement was committed.
      // The Wi-Fi handle is opaque. Compare the validated BLE registration
      // with the logical recording key, never with the handle returned by open.
      if (bleOwner === wifiOwner || previous.journal.sinkRegistrationId !== identity.sinkId || !journal.bleCommit
          || canonical(journal.bleCommit) !== canonical(previous.journal)) return conflict();
      if (finishHandoff) {
        if (canonical(await persistence.load(key, context)) !== canonical(previous.journal)) return conflict();
        await retireCheckpoint(persistence, key + '/local-wifi', context, journal);
      }
      return previous;
    }
  } else if (journal.bleCommit && !journal.bleProposal) return conflict();
  return { transport: 'local_wifi', journal, checkpoint, native: null, priorBle: previous };
}

/** Capacity can change on reconnect. Keep the original parameters and ask the
 * active GATT connection once for a fresh MTU if its recorded value is too
 * small. This never admits a transfer: Rust must still validate the full plan.
 * A BLE replacement may project the original sizes only for a verified parent. */
export async function bleResumeWriteBytes(checkpoint: JsValue, capability: Fields,
  decision: { uploadSessionId: string; ownerRevision: number }, mtu: number,
  observeMtu?: () => Promise<number>): Promise<number> {
  if (!checkpoint) return mtu - 3;
  const saved = fields(checkpoint);
  if (saved.uploadSessionId !== decision.uploadSessionId || saved.ownerRevision !== decision.ownerRevision) return mtu - 3;
  const packets = saved.windowPackets;
  const payload = saved.dataPayloadBytes;
  if (typeof packets !== 'number' || typeof payload !== 'number') return conflict();
  if (packets > Number(capability.maximumWindowPackets) || packets > Number(capability.maximumMissingSequences)
      || payload > Number(capability.maximumDataPayloadBytes)) {
    throw new BotaJsHostError('BOTA_UPLOAD_BLE_RESUME_CAPABILITY', 'TransferRecording');
  }
  // ATT value capacity must cover START_ACK, original DATA and an all-missing WINDOW_ACK.
  const required = Math.max(140, 28 + payload, 68 + 4 * packets);
  if (mtu - 3 < required && observeMtu) {
    mtu = await observeMtu();
    if (!Number.isInteger(mtu) || mtu < 23 || mtu > 517) throw new BotaJsHostError('invalid_mtu', 'TransferRecording');
  }
  if (mtu - 3 < required) throw new BotaJsHostError('BOTA_UPLOAD_BLE_RESUME_MTU', 'TransferRecording', true);
  return mtu - 3;
}

export async function readPrefixFlags(endpoint: GattAddress, read: (endpoint: GattAddress) => Promise<unknown>,
  context: JsHostContext): Promise<number | undefined> {
  let value: unknown;
  try { value = await read(endpoint); }
  catch (error) {
    const reason = error as Partial<GattAddress> & {code?:string};
    if (reason?.code === 'characteristic_not_found' && reason.peripheralId === endpoint.peripheralId &&
        reason.serviceUuid === endpoint.serviceUuid && reason.characteristicUuid === endpoint.characteristicUuid) return undefined;
    throw error;
  }
  if (!(value instanceof Uint8Array) || value.length !== 2 || value[0] !== 1 || ![0,1,3].includes(value[1]!))
    throw new BotaJsHostError('invalid_capability',context.operation);
  return value[1]!;
}

export interface TransferOwner {
  transport: 'ble' | 'local_wifi';
  published: boolean;
  recoveryOnly?: 'history' | 'confirmation';
  /** Negotiated by the managed provider for firmware that migrates a durable BLE prefix. */
  blePrefixResume?: boolean;
  wifiPrefixResume?: boolean;
  previousOwner?: { sessionId: string; ownerRevision: number };
  previousBleOwner?: { sessionId: string; ownerRevision: number };
}

export function proposeWifiPrefix(saved: SavedTransfer | undefined, owner: TransferOwner | undefined): boolean {
  if (saved?.transport !== 'local_wifi') return false;
  const point = saved.checkpoint;
  const enabled = owner?.transport === 'ble' && owner.wifiPrefixResume === true && !owner.published
    && point.next_ciphertext_offset !== '0' && point.next_ciphertext_offset !== point.ciphertext_length;
  if (!enabled && saved.journal.bleProposal) return conflict();
  return enabled;
}

/** Wi-Fi may have advanced beyond the last BLE window. Keep its owner for
 * Wi-Fi validation and use only the independently proven BLE parent on air. */
export function bleSource(saved: SavedTransfer | undefined, owner: TransferOwner | undefined): SavedTransfer | undefined {
  if (saved?.transport !== 'local_wifi') return saved;
  if (proposeWifiPrefix(saved, owner)) return undefined;
  const ble = saved.priorBle;
  if (!ble || owner?.transport !== 'ble' || owner.published || !owner.blePrefixResume
      || ble.checkpoint.next_ciphertext_offset === '0'
      || saved.checkpoint.next_ciphertext_offset === saved.checkpoint.ciphertext_length) return undefined;
  const parent = owner.previousBleOwner;
  const native = fields(ble.native);
  const wifiOffset = saved.checkpoint.next_ciphertext_offset;
  if (!parent || !owner.previousOwner || parent.sessionId !== native.uploadSessionId
      || parent.ownerRevision !== native.ownerRevision || parent.ownerRevision >= owner.previousOwner.ownerRevision
      || parent.sessionId === owner.previousOwner.sessionId
      || typeof wifiOffset !== 'string' || !/^[1-9][0-9]{0,19}$/.test(wifiOffset)
      || BigInt(String(native.nextCiphertextOffset)) > BigInt(wifiOffset)) return conflict();
  return ble;
}

/** A planning candidate only. Never publish it to storage or substitute it for
 * the actual checkpoint during replacement authorization. The ordinary Rust
 * planner enforces the original window, payload and MTU just as for reconnects. */
export function planBleCheckpoint(checkpoint: JsValue, owner: TransferOwner | undefined,
  decision: { uploadSessionId: string; ownerRevision: number }, transportSessionId: string): JsValue {
  if (!checkpoint || owner?.blePrefixResume !== true || owner.transport !== 'ble' || owner.published) return checkpoint;
  const old = fields(checkpoint);
  if (old.ownerRevision === decision.ownerRevision || old.nextCiphertextOffset === '0') return checkpoint;
  const prior = owner.previousBleOwner ?? owner.previousOwner;
  if (!prior || prior.sessionId !== old.uploadSessionId || prior.ownerRevision !== old.ownerRevision
      || decision.ownerRevision <= prior.ownerRevision || decision.uploadSessionId.toLowerCase() === prior.sessionId.toLowerCase()
      || old.transportSessionId === transportSessionId) return conflict();
  return { ...old, uploadSessionId: decision.uploadSessionId, ownerRevision: decision.ownerRevision, transportSessionId };
}

/** An unanswered proposal may already be durable on the peer. Reuse its
 * negotiated sizes on this owner, without treating it as a committed window. */
export function planWifiProposal(core: Pick<RawJsCoreFactory, 'codec'>, local: Fields, proposal: JsValue,
  decision: { uploadSessionId: string; ownerRevision: number }, transportSessionId: string): JsValue {
  const point = fields(fields(proposal).point);
  if (point.owner_revision !== decision.ownerRevision) return null;
  if (point.transport_session_id === transportSessionId) return conflict();
  const identity = fields(core.codec('encryptedUploadV2LocalIdentity', local));
  const native = fields(core.codec('nativeEncryptedUploadV2Checkpoint', { ...local, journal: {
    version: 1, scope: local.scope!, sinkRegistrationId: identity.sinkId!, checkpoint: point,
    receiverCheckpoint: { revision: point.checkpoint_revision!, next_ciphertext_offset: point.next_ciphertext_offset!,
      prefix_sha256: point.prefix_sha256!, highest_contiguous_sequence: 0 },
  } }));
  if (native.uploadSessionId !== decision.uploadSessionId) return conflict();
  return { ...native, transportSessionId };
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

export async function retireCheckpoint(store: JsPersistencePort, key: string, context: JsHostContext, expected?: Fields): Promise<void> {
  if (expected && (canonical(await store.load(key, context)) !== canonical(expected)
      || store.namespace !== expected.scope || context.signal.aborted)) {
    throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
  }
  await store.remove(key, context);
  if (await store.load(key, context) !== null) {
    throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
  }
}
