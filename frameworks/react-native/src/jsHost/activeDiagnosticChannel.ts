import type {
  GattAddress,
  JsBlePort,
  JsHostContext,
  JsHostSubscription,
  JsValue,
  RawJsCoreFactory,
} from './contracts';

export interface DiagnosticProfile {
  service: string;
  request: string;
  response: string;
}
export interface DiagnosticOwner {
  deviceId: string;
  mtu: number;
  check(): void;
  nextTx(): number;
  queue<T>(work: (context: JsHostContext) => Promise<T>, signal: AbortSignal): Promise<T>;
  gatt<T>(context: JsHostContext, work: () => Promise<T>): Promise<T>;
  ble: JsBlePort;
  codec: RawJsCoreFactory['codec'];
  cleanupFailed(error: unknown): void;
}
export type Fields = Record<string, JsValue>;
export function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw diagnosticError('invalid_response');
  return value as Fields;
}
export function diagnosticError(code: string) {
  return Object.assign(new Error(code), { code });
}
export function diagnosticCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : 'diagnostics_failed';
}

function validate(profile: DiagnosticProfile) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ids = [profile.service, profile.request, profile.response].map((id) => id?.toLowerCase());
  // Never send diagnostic requests to an existing business characteristic.
  if (
    !ids.every((id) => id && uuid.test(id)) ||
    new Set(ids).size !== 3 ||
    ids.slice(1).some((id) => /^b07a[0-9a-f]{4}-/.test(id) && !/^b07a0007-(?!000[012]-)/.test(id))
  ) {
    throw diagnosticError('invalid_diagnostic_profile');
  }
}

export class DiagnosticChannel {
  private subscription?: JsHostSubscription;
  private controller = new AbortController();
  private receive?: (bytes: Uint8Array) => void;
  private reject?: (error: unknown) => void;
  private maxBytes = 4096;
  setMaxBytes(bytes: number) {
    this.maxBytes = bytes;
  }
  private busy = false;
  private epoch = 0;
  private disposed?: Promise<void>;

  constructor(
    private owner: DiagnosticOwner,
    private profile: DiagnosticProfile
  ) {
    validate(profile);
  }

  private address(characteristicUuid: string): GattAddress {
    return { peripheralId: this.owner.deviceId, serviceUuid: this.profile.service, characteristicUuid };
  }
  async attach() {
    const { owner, profile } = this;
    await owner.queue(async (context) => {
      owner.check();
      const secure = owner.ble.ensureSecure ?? owner.ble.verifyDiagnosticSecurity;
      if (!owner.ble.hasDiagnosticPair || !secure)
        throw diagnosticError('diagnostic_transport_unavailable');
      const pair = await owner.gatt(context, () =>
        owner.ble.hasDiagnosticPair!(
          owner.deviceId,
          profile.service,
          profile.request,
          profile.response,
          context
        )
      );
      if (!pair) throw diagnosticError('unsupported_firmware');
      await owner.gatt(context, () => secure.call(owner.ble, owner.deviceId, context));
      owner.check();
      const sub = await owner.gatt(context, () =>
        owner.ble.subscribe(
          { ...this.address(profile.response), subscriptionType: 'indication' },
          (data) => {
            try {
              owner.check();
              if (!(data instanceof Uint8Array)) throw diagnosticError('invalid_response');
              this.receive?.(data);
            } catch (error) {
              this.reject?.(error);
            }
          },
          context,
          () => {
            void this.dispose().catch(() => {});
          }
        )
      );
      this.subscription = sub;
      if (this.controller.signal.aborted) {
        await sub.remove();
        throw diagnosticError('interrupted');
      }
    }, this.controller.signal);
  }

  async request(op: number, body: Fields): Promise<Fields> {
    if (this.busy) throw diagnosticError('operation_in_progress');
    if (this.controller.signal.aborted) throw diagnosticError('interrupted');
    this.busy = true;
    const epoch = this.epoch;
    const { owner } = this;
    try {
      return await owner.queue(async (context) => {
        owner.check();
        const tx = owner.nextTx();
        const codec = (action: Fields) => owner.codec('activeDiagnostics', action);
        try {
          for (let attempt = 0; attempt < 3; attempt++) {
            const frames = codec({ action: 'begin', op, tx, mtu: owner.mtu, body }) as number[][];
            const first = frames[0]!;
            if (first[8]! + 256 * first[9]! > this.maxBytes) throw diagnosticError('request_too_large');
            let resolve!: (value: Fields) => void;
            let reject!: (reason: unknown) => void;
            const reply = new Promise<Fields>((yes, no) => {
              resolve = yes;
              reject = no;
            });
            void reply.catch(() => {});
            const abort = () => reject(diagnosticError('interrupted'));
            this.reject = reject;
            this.receive = (bytes) => {
              try {
                const data = codec({ action: 'push', tx, bytes: Array.from(bytes) });
                if (data !== null) resolve(fields(data));
              } catch {
                reject(diagnosticError('invalid_response'));
              }
            };
            context.signal.addEventListener('abort', abort);
            this.controller.signal.addEventListener('abort', abort);
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              for (const frame of frames) {
                owner.check();
                if (this.controller.signal.aborted || this.epoch !== epoch)
                  throw diagnosticError('interrupted');
                await owner.gatt(context, () =>
                  owner.ble.write(
                    this.address(this.profile.request),
                    Uint8Array.from(frame),
                    true,
                    context
                  )
                );
              }
              timer = setTimeout(() => reject(diagnosticError('diagnostic_reply_timeout')), 5000);
              const response = await reply;
              owner.check();
              if (response.ok === false) {
                const reason = String(response.error);
                const known = [
                  'busy',
                  'denied',
                  'expired',
                  'revision_changed',
                  'revoked',
                  'not_supported',
                  'unavailable',
                  'conflict',
                  'invalid_request',
                  'invalid_proof',
                  'clock_untrusted',
                  'authorization_required',
                  'stale_prompt',
                  'not_found',
                ];
                throw diagnosticError(known.includes(reason) ? reason : 'device_error');
              }
              if (response.ok !== true) throw diagnosticError('invalid_response');
              return fields(response.data ?? {});
            } catch (error) {
              if (diagnosticCode(error) !== 'diagnostic_reply_timeout' || attempt === 2) throw error;
            } finally {
              clearTimeout(timer);
              this.receive = this.reject = undefined;
              context.signal.removeEventListener('abort', abort);
              this.controller.signal.removeEventListener('abort', abort);
            }
          }
          throw diagnosticError('diagnostic_reply_timeout');
        } finally {
          codec({ action: 'end', tx });
        }
      }, this.controller.signal);
    } finally {
      this.busy = false;
    }
  }
  interruptRequest() {
    this.epoch++;
    this.reject?.(diagnosticError('interrupted'));
  }
  dispose(): Promise<void> {
    this.controller.abort();
    this.reject?.(diagnosticError('interrupted'));
    return (this.disposed ??= (this.subscription?.remove() ?? Promise.resolve()).catch((error) => {
      this.owner.cleanupFailed(error);
      throw diagnosticError('cleanup_failed');
    }));
  }
}
