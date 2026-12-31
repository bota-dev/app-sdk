import { isForeground, observeForegroundProbe } from './foregroundProbe';
import { formatAdvertisedMac } from '../deviceModel';
import type { BleMonitor } from './bleDiagnostics';
import type {
  BotaJsHostPorts, CoreCapability, GattAddress, JsEffectContext, JsEffectHandler,
  JsHostContext, JsHostSubscription, JsValue, JsWorkflowOptions, JsWorkflowResult,
  RawCoreEffect, RawCoreRequest, RawCoreResult, RawJsCoreEngine, RawJsCoreFactory,
} from './contracts';
import { classifyFirmwareCandidate } from './firmwareCandidate';
import { checkpointDiagnostic, diagnosticFirmwareVersion, firmwareEffectKind, reportFirmwareDiagnostic } from './firmwareDiagnostics';

declare const performance: { now(): number };

export class BotaJsHostError extends Error {
  readonly code: string;
  readonly operation: string;
  readonly retryable: boolean;
  readonly protocolStatus?: number;
  readonly reason?: string;
  readonly installedVersion?: string;

  constructor(code: string, operation: string, retryable = false, protocolStatus?: number, reason?: string, installedVersion?: string) {
    super(reason === 'firmware_version_confirmation_timeout'
      ? `${operation}: timed out confirming the installed firmware version` : `${operation}: ${code}`);
    this.name = 'BotaJsHostError';
    this.code = code;
    this.operation = operation;
    this.retryable = retryable;
    this.protocolStatus = protocolStatus;
    this.reason = reason;
    this.installedVersion = installedVersion;
  }
}

interface Owner {
  kind: 'workflow' | 'direct';
  operation: string;
  operationId: string;
  generation: string;
  cancellation: number[];
  controller: AbortController;
  cleanupController: AbortController;
  requests: Map<string, RawCoreEffect>;
  queue: RawCoreEffect[];
  subscriptions: Map<string, JsHostSubscription>;
  scanStartup?: Promise<void>;
  startKnownLinkDeadline?: () => void;
  pendingConnect?: { id: string; interrupt(): void };
  knownLinkReady?: boolean;
  activeScanRequest?: string;
  finishScanWindow?: () => void;
  scanAttempt: number;
  firmwareCandidates?: Map<string, { candidateOrdinal: number; candidateMatch: 'bound_address' | 'stored_id' | 'serial_suffix' }>;
  retainedGattId?: string;
  bleSubscriptions: Map<string, { effect: RawCoreEffect; peripheralId?: string }>;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  cleanups: Array<() => Promise<void>>;
  pending: Set<Promise<unknown>>;
  notifications: JsValue[];
  result: Promise<JsWorkflowResult>;
  resolve(value: JsWorkflowResult): void;
  reject(error: unknown): void;
  settled: Promise<void>;
  settle(): void;
  status: JsValue;
  command?: JsValue;
  options: JsWorkflowOptions;
  pumping: boolean;
  cancelling: boolean;
  finished: boolean;
  cleaning: boolean;
  started: boolean;
  failure?: unknown;
  cleanupFailure?: unknown;
  cleanupBarrier?: Promise<void>;
  handoverDispatched?: boolean;
  transferControl?: { controller: AbortController; settled: Promise<void> };
  cancelPromise?: Promise<void>;
  removeExternalAbort?: () => void;
  firmwareCheckpointPhase?: string;
  loadedFirmwarePhase?: string;
  verifyRequestId?: string;
  firmwareLinkNeedsSecurity?: boolean;
}

const record = (value: JsValue): { readonly [key: string]: JsValue } => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BotaJsHostError('invalid_core_effect', 'HostEffect');
  }
  return value as { readonly [key: string]: JsValue };
};
// This effect follows the Rust serial check. Never transfer hints between
// scoped records, serials or OS peripheral IDs, or replace fresh evidence.
function retainConnectionHints(next: { readonly [key: string]: JsValue }, prior?: JsValue): JsValue {
  if (!prior || typeof prior !== 'object' || !('device' in prior) || prior.device !== next.device) return next;
  const previous = prior.candidate;
  if (!previous || typeof previous !== 'object' || !('peripheral_id' in previous)) return next;
  const candidate = record(next.candidate!);
  if (candidate.peripheral_id !== previous.peripheral_id) return next;
  const name = typeof previous.name === 'string' && previous.name.trim() ? previous.name : null;
  const address = formatAdvertisedMac(previous.advertised_address);
  return { ...next, candidate: { ...candidate, name: candidate.name ?? name,
    advertised_address: candidate.advertised_address ?? address } };
}

const tag = (value: JsValue): [string, JsValue] => {
  if (typeof value === 'string') return [value, null];
  const entries = Object.entries(record(value));
  if (entries.length !== 1) throw new BotaJsHostError('invalid_core_effect', 'HostEffect');
  return entries[0]!;
};
const string = (value: JsValue | undefined): string => {
  if (typeof value !== 'string') throw new BotaJsHostError('invalid_core_effect', 'HostEffect');
  return value;
};
const decimal = (value: JsValue | undefined): string => {
  const result = string(value);
  if (!/^(0|[1-9][0-9]{0,19})$/.test(result) || BigInt(result) > 18446744073709551615n) {
    throw new BotaJsHostError('invalid_core_identity', 'HostEffect');
  }
  return result;
};
const bytes = (value: JsValue | undefined): Uint8Array => {
  if (!Array.isArray(value) || value.length > 65536 ||
      value.some(byte => typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new BotaJsHostError('invalid_core_bytes', 'HostEffect');
  }
  return Uint8Array.from(value as number[]);
};
const hex = (value: readonly number[]): string => value.map(byte => byte.toString(16).padStart(2, '0')).join('');

/** Executes shared-core effects over primitive OS capabilities with one exact owner. */
export class BotaJsHostExecutor {
  readonly ports: BotaJsHostPorts;
  readonly core: RawJsCoreFactory;
  private readonly engine: RawJsCoreEngine;
  private readonly handlers = new Map<string, JsEffectHandler>();
  private active: Owner | undefined;
  private generation = 0n;
  private destroyed = false;
  private destroyPromise: Promise<void> | undefined;
  private gattTail: Promise<void> = Promise.resolve();
  private peripheralId: string | undefined;
  private uncertainResourceFailure: unknown;
  private borrowedControl: Promise<unknown> | undefined;
  private readonly namespace: string;
  private readonly retainedHits = new WeakMap<AbortSignal, { id: string; windows: number; remaining: number }>();
  private readonly scopeSignal?: AbortSignal;
  private readonly scopeCheck?: () => void;
  private scopeInvalidated = false;
  private readonly invalidateScope = () => {
    this.scopeInvalidated = true;
    const owner = this.active;
    owner?.transferControl?.controller.abort();
    if (owner && !owner.finished) {
      owner.failure ??= new BotaJsHostError('scope_changed', owner.operation);
      void this.cancel(owner.operationId).catch(() => {});
    }
  };

  constructor(core: RawJsCoreFactory, ports: BotaJsHostPorts, private readonly diagnostics?: BleMonitor) {
    if (!ports.persistence.namespace.trim()) throw new BotaJsHostError('invalid_scope', 'Configure');
    this.core = core;
    this.ports = ports;
    this.namespace = ports.persistence.namespace;
    this.scopeSignal = ports.signal;
    this.scopeCheck = ports.checkScope;
    this.engine = core.createEngine();
    this.scopeSignal?.addEventListener('abort', this.invalidateScope, { once: true });
    if (this.scopeSignal?.aborted) this.invalidateScope();
  }

  get connectedPeripheralId(): string | undefined { return this.peripheralId; }
  get activeOperationId(): string | undefined { return this.active?.operationId; }

  get cleanupUncertain(): boolean { return !!this.uncertainResourceFailure; }

  /** Move ownership synchronously between two idle executors in the same scope. */
  takePreconnection(source: BotaJsHostExecutor, loop: AbortSignal, attempt: AbortSignal): void {
    this.checkControlAdmission('Reconnect');
    source.checkControlAdmission('Reconnect');
    if (this.peripheralId || !source.peripheralId || source.namespace !== this.namespace || loop.aborted) {
      throw new BotaJsHostError('stale_host_owner', 'Reconnect');
    }
    const hit = source.retainedHits.get(attempt);
    if (hit) this.retainedHits.set(loop, hit);
    this.peripheralId = source.peripheralId;
    source.peripheralId = undefined;
  }

  /** Queue admission may wait for its exact ordinary owner; it never claims that owner. */
  checkControlAdmission(operation: string, ordinaryOwnerId?: string): void {
    if (this.destroyed) throw new BotaJsHostError('runtime_destroyed', operation);
    this.requireScope(operation);
    if (this.uncertainResourceFailure) throw new BotaJsHostError('cleanup_incomplete', operation);
    const owner = this.active;
    if (owner && (owner.kind !== 'direct' || owner.operationId !== ordinaryOwnerId ||
        owner.cancelling || owner.finished)) {
      throw new BotaJsHostError('operation_in_progress', operation);
    }
  }

  /** A direct/passive port failed teardown; no new owner may reuse its resources. */
  markCleanupFailed(error: unknown): void {
    this.uncertainResourceFailure ??= error;
    const owner = this.active;
    owner?.transferControl?.controller.abort();
    if (owner) {
      owner.cleanupFailure ??= error;
      if (!owner.finished) void this.cancel(owner.operationId).catch(() => {});
    }
  }

  /** The owning host calls this only after its exact OS disconnect is confirmed. */
  didDisconnect(peripheralId: string): void {
    if (this.peripheralId === peripheralId) this.peripheralId = undefined;
  }

  handoverDispatched(context: JsHostContext): void {
    this.check(context);
    const owner = this.active!;
    if (owner.operation !== 'TransferRecording' || owner.kind !== 'workflow' || !this.peripheralId || owner.cancelling) {
      throw new BotaJsHostError('stale_host_owner', context.operation);
    }
    owner.handoverDispatched = true;
  }

  /** A Bluetooth-only disconnect must not cancel the owner resolving TAKEOVER or reading HTTPS. */
  async disconnectHandover(operationId: string, close: (context: JsHostContext) => Promise<void>): Promise<boolean> {
    const owner = this.active;
    if (!owner?.handoverDispatched || owner.operationId !== operationId) return false;
    if (owner.transferControl) {
      owner.transferControl.controller.abort();
      await owner.transferControl.settled;
    }
    if (this.active !== owner) throw new BotaJsHostError('stale_host_owner', 'Disconnect');
    await this.duringFileTransfer(operationId, close);
    return true;
  }

  /** Route this exact OS link event through the owning live core subscription. */
  async peripheralDisconnected(peripheralId: string, reasonCode: number | null = null): Promise<boolean> {
    if (this.peripheralId !== peripheralId) return false;
    this.peripheralId = undefined;
    const owner = this.active;
    owner?.transferControl?.controller.abort();
    if (!owner || owner.handoverDispatched || owner.finished || owner.controller.signal.aborted) return true;
    const subscription = [...owner.bleSubscriptions.values()].find(value => value.peripheralId === peripheralId);
    if (owner.kind === 'workflow' && subscription) {
      await this.externalBleEvent(owner, subscription.effect, {
        Disconnected: { peripheral_id: peripheralId,
          reason_code: reasonCode !== null && Number.isInteger(reasonCode) && reasonCode >= 0 && reasonCode <= 65535 ? reasonCode : null },
      });
    } else if (owner.kind === 'workflow' && owner.operation === 'UpdateFirmware' &&
        owner.notifications.some(value => {
          const notification = record(value).FirmwareProgress;
          if (notification === undefined) return false;
          const phase = record(record(notification).progress!).phase;
          return phase === 'Reconnecting' || phase === 'Rebooting';
        })) {
      // The core already accepted the closed status stream and began recovery.
      // A later OS event belongs to that lost link, not a replacement operation.
    } else {
      owner.failure ??= new BotaJsHostError('connection_failed', owner.operation, true);
      await this.cancel(owner.operationId);
    }
    return true;
  }

  /** Register JS mechanics for sink/material effects not handled by the generic executor. */
  registerHandler(family: string, handler: JsEffectHandler): void {
    if (this.active || this.destroyed) throw new BotaJsHostError('operation_in_progress', 'RegisterHost');
    if (this.handlers.has(family)) throw new BotaJsHostError('duplicate_host_handler', 'RegisterHost');
    this.handlers.set(family, handler);
  }

  async run(command: JsValue | ((context: JsHostContext) => Promise<JsValue>), options: JsWorkflowOptions,
    cleanup?: (context: JsHostContext) => Promise<void>): Promise<JsWorkflowResult> {
    const owner = this.claim(options, 'workflow');
    if (cleanup) owner.cleanups.push(() => cleanup(this.context(owner, '0')));
    if (typeof command !== 'function') owner.command = command;
    try {
      await this.initializeCancellation(owner);
      if (owner.controller.signal.aborted) throw new BotaJsHostError('operation_cancelled', owner.operation);
      const prepared = typeof command === 'function'
        ? await this.track(owner, command(this.context(owner, '0'))) : command;
      if (typeof command === 'function') {
        if (owner.controller.signal.aborted) throw new BotaJsHostError('operation_cancelled', owner.operation);
        this.check(this.context(owner, '0'));
      }
      owner.command = prepared;
      owner.started = true;
      this.accept(owner, this.request(owner, {
        action: 'start', command: prepared, capabilities: options.capabilities ?? this.capabilities(),
      }));
      this.pump(owner);
    } catch (error) {
      owner.failure = error;
      if (owner.started) await this.cancel(owner.operationId);
      else await this.finish(owner);
    }
    return owner.result;
  }

  async direct<T>(operation: string, body: (context: JsHostContext) => Promise<T>,
    options: Pick<JsWorkflowOptions, 'operationId' | 'signal'> = {}): Promise<T> {
    const owner = this.claim({ ...options, operation }, 'direct');
    try {
      await this.initializeCancellation(owner);
      if (owner.controller.signal.aborted) throw new BotaJsHostError('operation_cancelled', owner.operation);
      const context = this.context(owner, '0');
      const value = await this.track(owner, body(context));
      this.check(context);
      await this.finish(owner);
      if (owner.cleanupFailure) throw owner.cleanupFailure;
      if (owner.failure) throw owner.failure;
      if (owner.controller.signal.aborted) throw new BotaJsHostError('operation_cancelled', operation);
      return value;
    } catch (error) {
      owner.failure = error;
      await this.finish(owner);
      throw error;
    }
  }

  /** The adapter admits the narrow control through shared Rust policy first. */
  async borrowDirect<T>(operationId: string, body: (context: JsHostContext) => Promise<T>): Promise<T> {
    const owner = this.active;
    if (!owner || owner.kind !== 'direct' || owner.operationId !== operationId || owner.cleaning ||
        owner.finished || this.borrowedControl) throw new BotaJsHostError('operation_in_progress', 'DeviceControl');
    const context = this.context(owner, '0');
    this.check(context);
    const work = this.track(owner, Promise.resolve().then(() => {
      this.check(context);
      return body(context);
    }));
    this.borrowedControl = work;
    try { const result = await work; this.check(context); return result; }
    finally { if (this.borrowedControl === work) this.borrowedControl = undefined; }
  }

  retireTransferControl(): void { this.active?.transferControl?.controller.abort(); }

  canControlFileTransfer(operationId: string): boolean {
    const owner = this.active;
    return !!owner && owner.kind === 'workflow' && owner.operation === 'TransferRecording' &&
      owner.operationId === operationId && owner.cancellation.length === 16 && !owner.transferControl &&
      !owner.cleaning && !owner.cancelling && !owner.finished && !owner.controller.signal.aborted &&
      !this.uncertainResourceFailure && !this.destroyed;
  }

  async duringFileTransfer<T>(operationId: string, body: (context: JsHostContext) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const owner = this.active;
    if (!owner || !this.canControlFileTransfer(operationId)) {
      throw new BotaJsHostError('operation_in_progress', 'DeviceControl');
    }
    const controller = new AbortController();
    const cancelControl = () => controller.abort();
    signal?.addEventListener('abort', cancelControl, { once: true });
    if (signal?.aborted) cancelControl();
    const context = { ...this.context(owner, '0'), signal: controller.signal };
    const work = Promise.resolve().then(async () => {
      this.check(context);
      const result = await body(context);
      this.check(context);
      return result;
    });
    owner.transferControl = { controller, settled: work.then(() => {}, () => {}) };
    try { return await work; }
    finally {
      signal?.removeEventListener('abort', cancelControl);
      owner.transferControl = undefined;
    }
  }

  /** All active GATT effects and direct controls use this same ordered queue. */
  async gatt<T>(context: JsHostContext, body: () => Promise<T>): Promise<T> {
    this.check(context);
    const ticket = this.diagnostics?.enqueue(context);
    const pending = this.gattTail.then(async () => {
      if (ticket) this.diagnostics!.enter(ticket, context);
      this.check(context);
      return body();
    });
    this.gattTail = ticket ? pending.then(
      value => this.diagnostics!.settle(ticket, context, value),
      error => this.diagnostics!.failed(ticket, context, error),
    ) : pending.then(() => undefined, () => undefined);
    try { return await pending; }
    catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'cleanup_incomplete') {
        this.markCleanupFailed(error);
      }
      throw error;
    }
  }

  check(context: JsHostContext): void {
    const owner = this.active;
    if (!owner || owner.finished || owner.operation !== context.operation ||
        owner.operationId !== context.operationId || owner.generation !== context.generation ||
        hex(owner.cancellation) !== context.cancellationId || context.signal.aborted) {
      throw new BotaJsHostError('stale_host_owner', context.operation);
    }
    // Terminal cleanup uses the captured cleanup signal and resources; it may
    // settle after logout, but normal work cannot enter the replacement scope.
    if (context.signal === owner.controller.signal || context.signal === owner.transferControl?.controller.signal) this.requireScope(context.operation);
  }

  async cancel(operationId: string): Promise<void> {
    const owner = this.active;
    if (!owner || owner.operationId !== operationId) return;
    if (owner.cancelPromise) return owner.cancelPromise;
    owner.cancelling = true;
    owner.controller.abort();
    owner.queue.length = 0;
    owner.requests.clear();
    if (owner.kind === 'workflow' && owner.started) {
      try { this.accept(owner, this.request(owner, { action: 'cancel' })); }
      catch (error) { owner.failure ??= error; }
      this.pump(owner);
    }
    owner.cancelPromise = owner.settled.then(() => {
      if (owner.cleanupFailure) throw owner.cleanupFailure;
    });
    return owner.cancelPromise;
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise;
    this.destroyed = true;
    this.retireTransferControl();
    this.destroyPromise = (async () => {
      let failure: unknown;
      const owner = this.active;
      if (owner) {
        try { await this.cancel(owner.operationId); } catch (error) { failure = error; }
      }
      await this.gattTail;
      if (this.peripheralId) {
        const context: JsHostContext = {
          operationId: 'destroy', operation: 'Disconnect', requestId: '0',
          cancellationId: '', generation: (++this.generation).toString(),
          signal: new AbortController().signal,
        };
        try { await this.ports.ble.disconnect(this.peripheralId, context); }
        catch (error) { failure ??= error; }
        this.peripheralId = undefined;
      }
      this.engine.dispose();
      this.scopeSignal?.removeEventListener('abort', this.invalidateScope);
      if (failure) throw failure;
    })();
    return this.destroyPromise;
  }

  private capabilities(): CoreCapability[] {
    const capabilities: CoreCapability[] = ['Ble', 'Timer', 'Persistence', 'Progress'];
    if (this.ports.files && this.handlers.has('RecordingSink')) capabilities.push('RecordingSink');
    if (this.ports.files && this.handlers.has('FirmwareBlob')) capabilities.push('FirmwareBlob');
    if (this.ports.network) capabilities.push('NetworkTransfer');
    if (this.handlers.has('HostMaterial')) capabilities.push('HostMaterial');
    return capabilities;
  }

  private claim(options: JsWorkflowOptions, kind: Owner['kind']): Owner {
    this.checkControlAdmission(options.operation);
    const generation = (++this.generation).toString();
    let resolve!: (value: JsWorkflowResult) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<JsWorkflowResult>((yes, no) => { resolve = yes; reject = no; });
    // Direct owners use the same settlement path without consuming workflow results.
    void result.catch(() => {});
    let settle!: () => void;
    const settled = new Promise<void>(yes => { settle = yes; });
    const owner: Owner = {
      kind,
      operation: options.operation, operationId: options.operationId ?? `js-${generation}`,
      generation, cancellation: [], controller: new AbortController(), cleanupController: new AbortController(),
      requests: new Map(), queue: [], subscriptions: new Map(), bleSubscriptions: new Map(), timers: new Map(), cleanups: [],
      scanAttempt: 0, pending: new Set(), notifications: [], result, resolve, reject, settled, settle,
      status: 'Idle', options, pumping: false, cancelling: false, finished: false,
      cleaning: false, started: false,
    };
    this.active = owner;
    if (options.signal) {
      const abort = () => { void this.cancel(owner.operationId).catch(() => {}); };
      options.signal.addEventListener('abort', abort, { once: true });
      owner.removeExternalAbort = () => options.signal!.removeEventListener('abort', abort);
      if (options.signal.aborted) owner.controller.abort();
    }
    return owner;
  }

  private requireScope(operation: string): void {
    if (this.scopeInvalidated || this.scopeSignal?.aborted || this.ports.persistence.namespace !== this.namespace) {
      this.scopeInvalidated = true;
      throw new BotaJsHostError('scope_changed', operation);
    }
    try { this.scopeCheck?.(); }
    catch { this.scopeInvalidated = true; throw new BotaJsHostError('scope_changed', operation); }
  }

  private async initializeCancellation(owner: Owner): Promise<void> {
    const random = await this.track(owner, Promise.resolve(this.ports.randomBytes(16)));
    if (!(random instanceof Uint8Array) || random.length !== 16) {
      throw new BotaJsHostError('invalid_entropy', owner.operation);
    }
    owner.cancellation = Array.from(random);
  }

  private context(owner: Owner, requestId: string): JsHostContext {
    return Object.freeze({
      operationId: owner.operationId, operation: owner.operation, requestId,
      cancellationId: hex(owner.cancellation), generation: owner.generation,
      signal: owner.cancelling || owner.controller.signal.aborted
        ? owner.cleanupController.signal : owner.controller.signal,
    });
  }

  private request(owner: Owner, input: Omit<RawCoreRequest, 'version' | 'generation' | 'operation' | 'cancellation_id'>): RawCoreResult {
    const response = this.engine.request({
      version: 1, generation: owner.generation, operation: owner.operation,
      cancellation_id: owner.cancellation, ...input,
    });
    if (!response.ok) throw new BotaJsHostError(response.error.code, response.error.operation,
      response.error.retryable, response.error.protocol_status);
    return response.result;
  }

  private accept(owner: Owner, result: RawCoreResult): void {
    if (!Array.isArray(result.effects)) throw new BotaJsHostError('invalid_core_effect', owner.operation);
    const status = tag(result.status)[0];
    if (['Completed', 'Cancelled', 'Failed'].includes(status)) {
      owner.requests.clear();
      owner.queue.length = 0;
      owner.controller.abort();
    }
    for (const effect of result.effects) {
      decimal(effect.request_id);
      if (effect.operation !== owner.operation || hex(effect.cancellation_id) !== hex(owner.cancellation) ||
          effect.cancellation_id.length !== 16 || owner.requests.has(effect.request_id)) {
        throw new BotaJsHostError('invalid_core_identity', owner.operation);
      }
      owner.requests.set(effect.request_id, effect);
      owner.queue.push(effect);
    }
    owner.status = result.status;
  }

  private pump(owner: Owner): void {
    if (owner.pumping || owner.finished || owner.cleaning) return;
    owner.pumping = true;
    while (owner.queue.length) {
      const effect = owner.queue.shift()!;
      const cleanup = owner.cancelling || owner.controller.signal.aborted;
      // Aborting a submitted port call does not prove its IO has settled. Keep
      // its leases until settlement before terminal effects reuse the resources.
      if (cleanup) owner.cleanupBarrier ??= Promise.allSettled([...owner.pending]).then(() => {});
      // Core effects encode dependencies. Start unrelated timers/persistence now;
      // the GATT lane orders only physical I/O, never a timer behind a blocked read.
      const work = (cleanup ? owner.cleanupBarrier!.then(() => this.execute(owner, effect)) : this.execute(owner, effect)).catch(error => {
        if (owner.cancelling || owner.controller.signal.aborted) {
          if (cleanup) owner.cleanupFailure ??= error;
          return;
        }
        owner.failure ??= error;
        void this.cancel(owner.operationId).catch(() => {});
      });
      void this.track(owner, work).finally(() => { this.pump(owner); });
    }
    owner.pumping = false;
    const status = tag(owner.status)[0];
    if (!owner.pending.size && (owner.cancelling || ['Completed', 'Cancelled', 'Failed'].includes(status))) {
      void this.finish(owner);
    }
  }

  private async emit(owner: Owner, effect: RawCoreEffect, kind: JsValue): Promise<void> {
    if (owner.finished || owner.cleaning || this.active !== owner || !owner.requests.has(effect.request_id)) return;
    if (['Completed', 'Cancelled', 'Failed'].includes(tag(owner.status)[0])) return;
    if (owner.controller.signal.aborted && !owner.cancelling) return;
    this.accept(owner, this.request(owner, { action: 'dispatch', event: { request_id: effect.request_id, kind } }));
    this.pump(owner);
  }

  private async externalBleEvent(owner: Owner, effect: RawCoreEffect, event: JsValue): Promise<void> {
    if (owner.finished || owner.controller.signal.aborted || this.active !== owner) return;
    const pending = Promise.resolve().then(async () => {
      this.requireScope(owner.operation);
      await this.emit(owner, effect, { Ble: event });
    });
    try { await this.track(owner, pending); }
    catch (error) {
      owner.failure ??= error;
      await this.cancel(owner.operationId);
    } finally { this.pump(owner); }
  }

  private async execute(owner: Owner, effect: RawCoreEffect): Promise<void> {
    const [family, value] = tag(effect.effect);
    const context: JsEffectContext = {
      ...this.context(owner, effect.request_id),
      emit: kind => this.emit(owner, effect, kind),
      addCleanup: cleanup => { owner.cleanups.push(cleanup); },
    };
    const handler = this.handlers.get(family);
    if (handler) {
      try {
        const event = await handler(value, context);
        if (event !== null) await this.emit(owner, effect, event);
      } catch (error) {
        reportFirmwareDiagnostic(this.ports, context, { stage: 'effect', phase: 'failed',
          effectFamily: family, effectKind: firmwareEffectKind(value) }, error);
        if (context.signal.aborted) return;
        if (['Completed', 'Cancelled', 'Failed'].includes(tag(owner.status)[0])) throw error;
        const failures: Record<string, string> = {
          RecordingSink: 'RecordingSinkFailed', FirmwareBlob: 'FirmwareBlobFailed', HostMaterial: 'HostMaterialFailed',
        };
        const streaming = family === 'RecordingSink' && [
          'AppendStreamingPlaintext', 'BeginStreamingEncrypted', 'AppendStreamingEncrypted', 'FinalizeStreaming',
        ].includes(tag(value)[0]);
        const failure = streaming ? 'StreamingSinkFailed' : failures[family];
        if (!failure) throw error;
        await this.emit(owner, effect, { [failure]: { platform_code: platformCode(error) } });
      }
      return;
    }
    switch (family) {
      case 'Notify': {
        owner.notifications.push(value);
        owner.options.onNotification?.(value);
        const [notification, payload] = tag(value);
        if (notification === 'Failed') {
          const original = record(record(payload).error!);
          const detail = typeof original.detail === 'string' ? original.detail : '';
          const restartRequired = detail === 'firmware restart requires explicit confirmation';
          const confirmationTimeout = detail === 'timed out confirming the installed firmware version';
          reportFirmwareDiagnostic(this.ports, context, { stage: 'workflow', phase: 'failed',
            protocolStatus: typeof original.protocol_status === 'number' ? original.protocol_status : undefined,
            failureReason: restartRequired ? 'firmware_restart_required' : confirmationTimeout ? 'version_confirmation_timeout' : detail === 'firmware blob returned an invalid chunk' ? 'invalid_chunk' :
              detail.startsWith('firmware blob read failed with code ') ? 'blob_read' :
              detail.startsWith('firmware checkpoint failed with code ') ? 'checkpoint' :
              detail === 'device rejected firmware upload or failed storage write' ? 'start_rejected' : 'other',
          }, original);
          const error = record(this.core.codec('normalizeWorkflowError', { error: original }));
          const code = owner.operation === 'TransferRecording' && error.code === 'feature_unavailable' && detail === 'local_wifi_disabled'
            ? 'local_wifi_disabled' : string(error.code);
          owner.failure = new BotaJsHostError(code, string(error.operation), error.retryable === true,
            typeof error.protocolStatus === 'number' ? error.protocolStatus : undefined,
            restartRequired ? 'firmware_restart_required' :
              confirmationTimeout ? 'firmware_version_confirmation_timeout' : typeof error.reason === 'string' ? error.reason : undefined,
            owner.options.firmwareConfirmation?.installedVersion);
        }
        return;
      }
      case 'Progress': {
        const progress = record(value);
        owner.options.onProgress?.(decimal(progress.completed_units), decimal(progress.total_units));
        return;
      }
      case 'Timer': await this.timer(owner, effect, value); return;
      case 'Ble':
        try { await this.ble(owner, effect, value, context); }
        catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'cleanup_incomplete') {
            this.markCleanupFailed(error);
          }
          if (context.signal.aborted) return;
          if (['Completed', 'Cancelled', 'Failed'].includes(tag(owner.status)[0])) throw error;
          if (error instanceof BotaJsHostError) throw error;
          await this.emit(owner, effect, { Ble: { Failed: { platform_code: platformCode(error) } } });
        }
        return;
      case 'Persistence':
        try { await this.persistence(owner, effect, value, context); }
        catch (error) {
          reportFirmwareDiagnostic(this.ports, context, { stage: 'effect', phase: 'failed',
            effectFamily: 'Persistence', effectKind: firmwareEffectKind(value) }, error);
          if (context.signal.aborted) return;
          if (['Completed', 'Cancelled', 'Failed'].includes(tag(owner.status)[0])) throw error;
          if (error instanceof BotaJsHostError) throw error;
          await this.emit(owner, effect, { PersistenceFailed: { platform_code: platformCode(error) } });
        }
        return;
      case 'Network':
        if (owner.options.firmwareConfirmation && tag(value)[0] === 'Download') {
          await owner.options.firmwareConfirmation.beforeTransfer(context);
          this.check(context);
        }
        try { await this.network(owner, effect, value, context); }
        catch (error) {
          if (context.signal.aborted) return;
          if (['Completed', 'Cancelled', 'Failed'].includes(tag(owner.status)[0])) throw error;
          if (error instanceof BotaJsHostError) throw error;
          const [, payload] = tag(value);
          const fields = record(payload);
          const id = decimal(fields.download_id ?? fields.upload_id);
          const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : null;
          await this.emit(owner, effect, { Network: { Failed: { transfer_id: id,
            status_code: typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
          } } });
        }
        return;
      default: throw new BotaJsHostError(`missing_primitive:${family}`, owner.operation);
    }
  }

  private async timer(owner: Owner, effect: RawCoreEffect, value: JsValue): Promise<void> {
    const [kind, payload] = tag(value);
    const timer = record(payload);
    const id = decimal(timer.timer_id);
    const previous = owner.timers.get(id);
    if (previous) clearTimeout(previous);
    owner.timers.delete(id);
    if (kind === 'Cancel') return;
    if (kind !== 'Schedule') throw new BotaJsHostError('invalid_core_effect', owner.operation);
    const delay = Number(decimal(timer.delay_ms));
    if (!Number.isSafeInteger(delay) || delay > 2147483647) throw new BotaJsHostError('invalid_core_deadline', owner.operation);
    const schedule = () => {
      const fire = () => {
        if (owner.timers.get(id) !== handle) return;
        clearTimeout(handle);
        owner.timers.delete(id);
        void this.emit(owner, effect, { TimerFired: { timer_id: id } }).catch(error => {
          owner.failure ??= error;
          void this.cancel(owner.operationId).catch(() => {});
        });
      };
      const handle = setTimeout(fire, delay);
      owner.timers.set(id, handle);
      if (owner.options.foregroundProbe && owner.activeScanRequest) owner.finishScanWindow = fire;
    };
    // The system request may legitimately wait out of range for hours. The
    // core deadline still bounds discovery and serial verification once linked.
    if (owner.options.knownPeripheralId && !owner.knownLinkReady) owner.startKnownLinkDeadline = schedule;
    else schedule();
  }

  private async ble(owner: Owner, effect: RawCoreEffect, value: JsValue, context: JsHostContext): Promise<void> {
    const [kind, payload] = tag(value);
    const fields = payload === null ? {} : record(payload);
    const address = (): GattAddress => ({
      serviceUuid: string(fields.service_uuid), characteristicUuid: string(fields.characteristic_uuid),
      ...(this.peripheralId ? { peripheralId: this.peripheralId } : {}),
    });
    const event = async (result: JsValue) => {
      if (!owner.cancelling || !context.signal.aborted) await this.emit(owner, effect, { Ble: result });
    };
    const verify = owner.options.firmwareVerify;
    const scanAttempt = owner.scanAttempt;
    const observeLink = async (stage: 'ble_connect' | 'service_discovery' | 'link_security', id: string, work: () => Promise<void>) => {
      if (!verify || !this.ports.onFirmwareDiagnostic) return this.gatt(context, work);
      const started = performance.now();
      const evidence = { stage, scanAttempt, ...owner.firmwareCandidates?.get(id), selectedStoredPeripheral: id === verify.peripheralId };
      const timing = () => ({ elapsedMs: Math.max(0, Math.round(performance.now() - started)),
        remainingMs: owner.options.firmwareRemainingMs?.() });
      reportFirmwareDiagnostic(this.ports, context, { ...evidence, phase: 'started', remainingMs: owner.options.firmwareRemainingMs?.() });
      try { await this.gatt(context, work); }
      catch (error) {
        reportFirmwareDiagnostic(this.ports, context, { ...evidence, ...timing(), phase: 'failed' }, error);
        throw error;
      }
      reportFirmwareDiagnostic(this.ports, context, { ...evidence, ...timing(), phase: 'completed' });
    };
    switch (kind) {
      case 'StartScan': {
        // Register the startup join before a port can synchronously report a
        // candidate whose shared-core response immediately requests StopScan.
        owner.activeScanRequest = effect.request_id;
        const scanAttempt = ++owner.scanAttempt;
        owner.retainedGattId = undefined;
        const scanStartedAt = Date.now();
        let observations = 0, rejectedObservations = 0, storedPeripheralSeen = false;
        const report = (phase: 'started' | 'completed' | 'failed', error?: unknown) => {
          reportFirmwareDiagnostic(this.ports, context, { stage: 'ble_scan', phase, scanAttempt,
            scanOwner: owner.operation, scanStartedAt,
            ...(verify ? { observations, rejectedObservations, storedPeripheralSeen } : {}),
            scanEndedAt: phase === 'started' ? undefined : Date.now(),
            remainingMs: owner.options.firmwareRemainingMs?.() }, error);
        };
        const current = () => owner.activeScanRequest === effect.request_id && !owner.controller.signal.aborted;
        let failed = false;
        const scanFailed = (error: unknown) => {
          if (!current() || failed) return;
          failed = true;
          report('failed', error);
          // Only the verified firmware reconnect scans in this workflow. Let the
          // reducer stop this scan and wait for cleanup before scheduling another.
          const code = error && typeof error === 'object' && 'errorCode' in error ? error.errorCode : undefined;
          const unsupportedScan = error && typeof error === 'object' && 'androidScanCallbackCode' in error &&
            error.androidScanCallbackCode === 4;
          if (owner.operation === 'UpdateFirmware' && !unsupportedScan &&
              (code === 600 || code === 103 || code === 104)) {
            void this.externalBleEvent(owner, effect, { Failed: { platform_code: String(code) } });
          } else {
            owner.failure ??= error;
            void this.cancel(owner.operationId).catch(() => {});
          }
        };
        owner.scanStartup = Promise.resolve().then(async () => {
          this.check(context);
          report('started');
          try {
            const mobile = this.ports.platform === 'android' || this.ports.platform === 'ios';
            const loop = owner.options.initialAutoReconnect ?? owner.options.retryAutoReconnect;
            const automatic = mobile && owner.operation === 'Reconnect' && loop?.aborted === false &&
              scanAttempt === 1 && isForeground(this.ports);
            const initial = automatic && !!owner.options.initialAutoReconnect;
            // Each subsequent attempt after a hit means adoption failed. Keep
            // scanning normally, but space retries of that same retained link.
            const prior = automatic ? this.retainedHits.get(loop) : undefined;
            const sameLink = prior && prior.id === owner.options.systemCandidate?.id ? prior : undefined;
            const radioOnly = !!sameLink && sameLink.remaining > 0;
            if (radioOnly) sameLink.remaining--;
            const system = automatic && !radioOnly ? owner.options.systemCandidate : undefined;
            if (system && loop) {
              let deadline: ReturnType<typeof setTimeout> | undefined;
              let found = false;
              try {
                found = await Promise.race([
                  system.lookup(system.id),
                  new Promise<false>(resolve => { deadline = setTimeout(() => resolve(false), 500); }),
                ]);
              } catch { /* Optional system lookup. Keep ordinary discovery available. */ }
              finally { if (deadline !== undefined) clearTimeout(deadline); }
              if (!current()) return;
              this.check(context);
              if (found === true && !loop.aborted && isForeground(this.ports)) {
                const windows = sameLink ? Math.min(4, sameLink.windows * 2) : 1;
                this.retainedHits.set(loop, { id: system.id, windows, remaining: windows });
                if (this.ports.platform === 'android') owner.retainedGattId = system.id;
                // Feed real system evidence through the same Rust selection,
                // link deadline, full serial check and secure adoption as RF.
                await event({ ScanResult: { candidate: {
                  peripheral_id: system.id, name: null, advertised_address: null, rssi: -127,
                } } });
                return;
              } else this.retainedHits.delete(loop);
            }
            // PLX can also inject a retained link into an ordinary scan. Never
            // bypass a radio window through that path, including nested retries.
            const nested = owner.options.nestedAutoReconnect;
            const skipRetained = nested && !nested.aborted && isForeground(this.ports) &&
              this.retainedHits.has(nested);
            const scanContext = automatic || skipRetained ? {
              ...context, lowLatencyScan: initial && this.ports.platform === 'android',
              systemLookupAttempted: !!skipRetained || radioOnly || (!!system && this.ports.platform === 'ios'),
            } : context;
            let probe: ReturnType<typeof observeForegroundProbe>;
            if (initial && owner.options.foregroundProbe) {
              try {
                probe = observeForegroundProbe(this.ports, this.core, owner.options.foregroundProbe, () => {
                  if (current() && !failed && !owner.options.initialAutoReconnect?.aborted) owner.finishScanWindow?.();
                });
                if (probe) owner.subscriptions.set('foreground-probe', probe);
              } catch { /* A missing visibility subscription leaves the standard scan deadline in force. */ }
            }
            const target = owner.options.reconnectTarget;
            const subscription = await this.ports.ble.scan(fields.allow_duplicates === true, observation => {
              if (!current() || failed) return;
              observations++;
              // An addressless RF callback may be the first half of a split
              // advertisement. Wait for enrichment before Rust can select by ID
              // or queue a same-name probe at the scan deadline.
              const { systemConnected, ...candidate } = observation;
              if (verify) {
                const candidateMatch = classifyFirmwareCandidate(verify, target?.address, observation);
                if (candidateMatch === 'rejected') { rejectedObservations++; return; }
                // Keep identity only in this operation. Export an ordinal shared across its scans.
                const known = owner.firmwareCandidates ??= new Map();
                const candidateOrdinal = known.get(candidate.peripheral_id)?.candidateOrdinal ?? known.size + 1;
                known.set(candidate.peripheral_id, { candidateOrdinal, candidateMatch });
              } else if (target) {
                const retainedLink = systemConnected && candidate.advertised_address === null &&
                  candidate.peripheral_id === target.peripheralId;
                if (!retainedLink && formatAdvertisedMac(candidate.advertised_address) !== target.address) return;
              }
              try { probe?.observe(candidate); }
              catch { probe?.close(); } // Optional evidence must never block ordinary discovery.
              if (verify && candidate.peripheral_id === verify.peripheralId) storedPeripheralSeen = true;
              void event({ ScanResult: { candidate: candidate as unknown as JsValue } }).catch(error => {
                owner.failure ??= error;
                void this.cancel(owner.operationId).catch(() => {});
              });
            }, scanContext, scanFailed);
            owner.subscriptions.set('scan', { async remove() {
              await subscription.remove();
              if (!failed) report('completed');
            } });
          } catch (error) {
            if (owner.operation !== 'UpdateFirmware' || (error && typeof error === 'object' &&
                'code' in error && error.code === 'cleanup_incomplete')) throw error;
            scanFailed(error);
          }
        });
        await owner.scanStartup;
        return;
      }
      case 'StopScan': {
        owner.activeScanRequest = undefined;
        owner.finishScanWindow = undefined;
        // StartScan reports its own failure through shared policy. A failed
        // startup has no returned subscription for this StopScan to remove.
        await owner.scanStartup?.catch(() => {});
        const probe = owner.subscriptions.get('foreground-probe');
        if (probe) { await probe.remove(); owner.subscriptions.delete('foreground-probe'); }
        const subscription = owner.subscriptions.get('scan');
        if (subscription) { await subscription.remove(); owner.subscriptions.delete('scan'); }
        await event('ScanStopped'); return;
      }
      case 'Connect': {
        const id = string(fields.peripheral_id);
        const known = owner.options.knownPeripheralId;
        const retained = owner.retainedGattId === id && !known && isForeground(this.ports);
        owner.retainedGattId = undefined;
        if (known && known !== id) throw new BotaJsHostError('identity_mismatch', owner.operation);
        // Only Rust schedules the attempt deadline. Relay its Disconnect to
        // the submitted port immediately while GATT still joins that exact IO.
        const controller = new AbortController();
        let cancelTrigger: 'attempt_timeout' | 'owner_abort' | undefined;
        const interrupt = (reason: 'attempt_timeout' | 'owner_abort') => {
          cancelTrigger ??= reason;
          controller.abort();
        };
        const abort = () => interrupt('owner_abort');
        const attempt = { id, interrupt: () => interrupt('attempt_timeout') };
        const candidateOrdinal = owner.firmwareCandidates?.get(id)?.candidateOrdinal;
        const onConnectCancel: JsHostContext['onConnectCancel'] = (phase, error) => {
          if (verify && cancelTrigger) reportFirmwareDiagnostic(this.ports, context, {
            stage: 'ble_connect_cancel', phase, cancelTrigger, scanAttempt, candidateOrdinal,
            selectedStoredPeripheral: id === verify.peripheralId,
          }, error);
        };
        owner.pendingConnect = attempt;
        context.signal.addEventListener('abort', abort, { once: true });
        if (context.signal.aborted) abort();
        try {
          await observeLink('ble_connect', id, () => {
            if (controller.signal.aborted) throw new BotaJsHostError('operation_cancelled', owner.operation);
            return this.ports.ble.connect(id, { ...context, signal: controller.signal,
              ...(retained ? { retainedGatt: true } : {}),
              ...(verify ? { firmwareCandidateOrdinal: candidateOrdinal, onConnectCancel } : {}),
            }, known ? 'known' : undefined);
          });
          // A port may return a late success after an abort. Its queued
          // Disconnect still runs, but the retired link must not be published.
          if (controller.signal.aborted) return;
        } catch (error) {
          // Preserve explicit admission refusals. A generic radio failure goes through Rust.
          const code = (error as { code?: unknown } | null)?.code;
          if (controller.signal.aborted && code !== 'cleanup_incomplete') return;
          if (known && typeof code === 'string' && /^(ble_security_|ble_pairing_|ble_permission_)/.test(code)) {
            throw new BotaJsHostError(code, owner.operation);
          }
          throw error;
        } finally {
          context.signal.removeEventListener('abort', abort);
          if (owner.pendingConnect === attempt) owner.pendingConnect = undefined;
        }
        if (known && !owner.controller.signal.aborted) {
          owner.knownLinkReady = true;
          owner.startKnownLinkDeadline?.();
          owner.startKnownLinkDeadline = undefined;
        }
        this.peripheralId = id;
        if (verify) owner.firmwareLinkNeedsSecurity = true;
        await event({ Connected: { peripheral_id: id } }); return;
      }
      case 'DiscoverServices': {
        const id = string(fields.peripheral_id);
        await observeLink('service_discovery', id, () => this.ports.ble.discoverServices(id, context));
        await event({ ServicesDiscovered: { peripheral_id: id } }); return;
      }
      case 'Disconnect': {
        const id = string(fields.peripheral_id);
        if (owner.pendingConnect?.id === id) owner.pendingConnect.interrupt();
        await this.gatt(context, () => this.ports.ble.disconnect(id, context));
        if (this.peripheralId === id) this.peripheralId = undefined;
        await event({ Disconnected: { peripheral_id: id, reason_code: null } }); return;
      }
      case 'Read': {
        const target = address();
        const identity = verify && target.serviceUuid === verify.identityService;
        const candidate = target.peripheralId ? owner.firmwareCandidates?.get(target.peripheralId) : undefined;
        const stage = identity && target.characteristicUuid === verify.versionCharacteristic ? 'version_read'
          : identity && target.characteristicUuid === verify.serialCharacteristic ? 'serial_read' : undefined;
        if (owner.operation === 'UpdateFirmware' && !this.peripheralId) {
          if (stage) reportFirmwareDiagnostic(this.ports, context, { stage, scanAttempt, ...candidate, phase: 'failed', noLink: true });
          await event({ Failed: { platform_code: null } });
          return;
        }
        // The core requests the protected version after matching the public serial on
        // a replacement link. Even reusing the same OS ID creates a new security session.
        if (stage === 'version_read' && owner.firmwareLinkNeedsSecurity && target.peripheralId && this.ports.ble.ensureSecure) {
          const id = target.peripheralId;
          try {
            await observeLink('link_security', id, () => this.ports.ble.ensureSecure!(id, context));
          } catch (error) {
            if (this.peripheralId === id) {
              const cleanup = { ...context, signal: owner.cleanupController.signal };
              try { await this.gatt(cleanup, () => this.ports.ble.disconnect(id, cleanup)); }
              catch (failure) { this.markCleanupFailed(failure); throw failure; }
              this.didDisconnect(id);
            }
            const code = (error as { code?: unknown } | null)?.code;
            // A new scan cannot grant permission, reverse user refusal, or add firmware support.
            if (code === 'ble_pairing_rejected' || code === 'ble_permission_required' ||
                code === 'ble_security_unavailable' || code === 'ble_security_firmware_required') {
              throw new BotaJsHostError(code, owner.operation);
            }
            throw error;
          }
          this.check(context);
          owner.firmwareLinkNeedsSecurity = false;
        }
        if (stage) reportFirmwareDiagnostic(this.ports, context, { stage, scanAttempt, ...candidate, phase: 'started' });
        const result = await this.gatt(context, () => this.ports.ble.read(target, context)).catch(error => {
          if (stage) reportFirmwareDiagnostic(this.ports, context, { stage, scanAttempt, ...candidate, phase: 'failed' }, error);
          throw error;
        });
        if (!(result instanceof Uint8Array)) {
          const error = new BotaJsHostError('missing_primitive:opaque_gatt_read', owner.operation);
          if (stage) reportFirmwareDiagnostic(this.ports, context, { stage, scanAttempt, ...candidate, phase: 'failed' }, error);
          throw error;
        }
        if (stage && this.ports.onFirmwareDiagnostic) {
          let decoded: JsValue | undefined;
          try { decoded = this.core.codec('decodeText', { bytes: Array.from(result), required: true }); }
          catch { /* Invalid text is reported without retaining the payload. */ }
          reportFirmwareDiagnostic(this.ports, context, { stage, scanAttempt, ...candidate, phase: 'completed',
            ...(stage === 'serial_read' ? { serialMatched: decoded === verify!.serial }
              : { installedVersion: diagnosticFirmwareVersion(decoded) }) });
        }
        await event({ ReadCompleted: { value: Array.from(result) } }); return;
      }
      case 'Write': {
        await this.gatt(context, async () => {
          const target = address(), payload = bytes(fields.payload);
          const write = () => this.ports.ble.write(target, payload, fields.with_response === true, context);
          const verify = owner.options.firmwareVerify;
          if (!verify || target.serviceUuid !== verify.service || target.characteristicUuid !== verify.control ||
              payload.length !== 5 || payload[0] !== 0x09) return write();
          // The status notification can arrive before the GATT write promise settles.
          owner.verifyRequestId = effect.request_id;
          const evidence = { stage: 'verify_write' as const, verifyFrameHex: hex(Array.from(payload)).toUpperCase() };
          reportFirmwareDiagnostic(this.ports, context, { ...evidence, phase: 'started' });
          try { await write(); }
          catch (error) {
            reportFirmwareDiagnostic(this.ports, context, { ...evidence, phase: 'failed' }, error);
            throw error;
          }
          reportFirmwareDiagnostic(this.ports, context, { ...evidence, phase: 'completed' });
        });
        await event('WriteCompleted'); return;
      }
      case 'Subscribe': {
        const characteristic = string(fields.characteristic_uuid);
        const key = `${string(fields.service_uuid)}/${characteristic}`;
        if (owner.subscriptions.has(key) || owner.bleSubscriptions.has(key)) throw new BotaJsHostError('duplicate_subscription', owner.operation);
        const binding = { effect, ...(this.peripheralId ? { peripheralId: this.peripheralId } : {}) };
        owner.bleSubscriptions.set(key, binding);
        const received: Uint8Array[] = [];
        const startupPolicy = record(this.core.codec('subscriptionStartupPolicy', { command: owner.command! }));
        const replayStartup = startupPolicy.replayBeforeSubscribed === true;
        let receivedBytes = 0;
        let ready = false;
        const subscription = await this.gatt(context, () => this.ports.ble.subscribe(address(), notification => {
          if (owner.bleSubscriptions.get(key) !== binding || owner.controller.signal.aborted) return;
          if (!(notification instanceof Uint8Array)) {
            owner.failure ??= new BotaJsHostError('missing_primitive:opaque_gatt_notification', owner.operation);
            void this.cancel(owner.operationId).catch(() => {}); return;
          }
          const verify = owner.options.firmwareVerify;
          if (owner.verifyRequestId && verify && fields.service_uuid === verify.service && characteristic === verify.status &&
              notification.length >= 2 && notification[0] === 0x09) {
            reportFirmwareDiagnostic(this.ports, context, { stage: 'verify_status',
              phase: notification[1] === 0 ? 'completed' : 'failed', protocolStatus: notification[1],
              verifyRequestId: owner.verifyRequestId, statusLength: notification.length,
              statusHeaderHex: hex(Array.from(notification.subarray(0, 2))).toUpperCase() });
          }
          if (!ready) {
            if (!replayStartup) return;
            receivedBytes += notification.byteLength;
            if (receivedBytes > 1048576 || received.length >= 256) {
              owner.failure ??= new BotaJsHostError('notification_queue_exceeded', owner.operation);
              void this.cancel(owner.operationId).catch(() => {}); return;
            }
            received.push(notification.slice()); return;
          }
          void event({ Notification: { characteristic_uuid: characteristic, value: Array.from(notification) } }).catch(error => {
            owner.failure ??= error;
            void this.cancel(owner.operationId).catch(() => {});
          });
        }, context, error => {
          if (owner.bleSubscriptions.get(key) !== binding || owner.finished || owner.controller.signal.aborted) return;
          void this.externalBleEvent(owner, effect, { Failed: { platform_code: platformCode(error) } }).catch(() => {});
        }));
        owner.subscriptions.set(key, subscription);
        ready = true;
        await event({ Subscribed: { characteristic_uuid: characteristic } });
        for (const notification of received) await event({ Notification: {
          characteristic_uuid: characteristic, value: Array.from(notification),
        } });
        return;
      }
      case 'Unsubscribe': {
        const key = `${string(fields.service_uuid)}/${string(fields.characteristic_uuid)}`;
        owner.bleSubscriptions.delete(key);
        const subscription = owner.subscriptions.get(key);
        if (subscription) { await subscription.remove(); owner.subscriptions.delete(key); }
        return;
      }
      default: throw new BotaJsHostError(`missing_primitive:Ble.${kind}`, owner.operation);
    }
  }

  private async persistence(owner: Owner, effect: RawCoreEffect, value: JsValue, context: JsHostContext): Promise<void> {
    const [kind, payload] = tag(value);
    const key = `workflow/${owner.operationId}`;
    const fields = payload === null ? {} : record(payload);
    switch (kind) {
      case 'LoadCheckpoint': {
        const checkpoint = await this.ports.persistence.load(key, context);
        const evidence = checkpointDiagnostic(checkpoint);
        owner.loadedFirmwarePhase = evidence.checkpointPhase;
        const recovery = owner.options.firmwareConfirmation;
        const remaining = recovery?.restoreBudget(checkpoint) ?? 0;
        reportFirmwareDiagnostic(this.ports, context, { stage: 'checkpoint_load', phase: 'completed', ...evidence,
          ...(recovery ? { remainingMs: remaining, verifiedAtMs: remaining > 0 ? recovery.verifiedAt() : undefined, installedVersion: diagnosticFirmwareVersion(recovery.installedVersion) } : {}) });
        if (recovery) {
          await this.emit(owner, effect, { FirmwareCheckpointLoaded: { checkpoint,
            installed_version: recovery.installedVersion, remaining_ms: remaining,
            restart_requested: recovery.restartRequested } });
        } else {
          await this.emit(owner, effect, { CheckpointLoaded: { checkpoint } });
        }
        return;
      }
      case 'SaveCheckpoint': {
        const checkpoint = record(fields.checkpoint!);
        const recovery = owner.options.firmwareConfirmation;
        const saved = recovery && checkpoint.phase === 'Reconnecting'
          ? { ...checkpoint, verified_at_ms: recovery.verifiedAt(), package_sha256: owner.options.firmwareDownload?.sha256 ?? null,
            verification_attempt: context.cancellationId }
          : checkpoint;
        await this.ports.persistence.save(key, saved, context);
        {
          const evidence = checkpointDiagnostic(fields.checkpoint);
          const phase = evidence.checkpointPhase ?? 'unknown';
          if (owner.firmwareCheckpointPhase !== phase) {
            reportFirmwareDiagnostic(this.ports, context, { stage: 'checkpoint_save', phase: 'completed', ...evidence,
              verifiedAtMs: recovery && phase === 'Reconnecting' ? recovery.verifiedAt() : undefined });
            owner.firmwareCheckpointPhase = phase;
          }
        }
        await this.emit(owner, effect, 'CheckpointSaved'); return;
      }
      case 'DeleteCheckpoint':
        await this.ports.persistence.remove(key, context);
        reportFirmwareDiagnostic(this.ports, context, { stage: 'checkpoint_remove', phase: 'completed' }); return;
      case 'SaveConnectionIdentity': {
        const key = `connection/${string(fields.device)}`;
        const mobile = this.ports.platform === 'android' || this.ports.platform === 'ios';
        let prior = mobile ? owner.options.savedConnection : undefined;
        if (mobile && owner.options.knownPeripheralId) {
          // Direct system connections have no advertisement. A cache miss must
          // not block a verified reconnect or bypass the required durable save.
          try { prior = await this.ports.persistence.load(key, context); }
          catch { prior = null; }
          this.check(context);
        }
        await this.ports.persistence.save(key, retainConnectionHints(fields, prior), context);
        await this.emit(owner, effect, 'ConnectionIdentitySaved'); return;
      }
      case 'SaveFactoryResetResult':
        await this.ports.persistence.save(`reset/${string(record(fields.result!).command_id)}`, fields.result!, context);
        await owner.options.beforeFactoryResetReceipt?.(fields.result!, context);
        await this.emit(owner, effect, 'FactoryResetResultSaved'); return;
      case 'DeleteFactoryResetResult':
        await this.ports.persistence.remove(`reset/${string(fields.command_id)}`, context);
        await this.emit(owner, effect, 'FactoryResetResultDeleted'); return;
      default: throw new BotaJsHostError(`missing_primitive:Persistence.${kind}`, owner.operation);
    }
  }

  private async network(owner: Owner, effect: RawCoreEffect, value: JsValue, context: JsHostContext): Promise<void> {
    const port = this.ports.network;
    if (!port) throw new BotaJsHostError('missing_primitive:network', owner.operation);
    const [kind, payload] = tag(value);
    const fields = record(payload);
    if (kind === 'Download') {
      const id = decimal(fields.download_id);
      const result = await port.download(id, (completed, total) => {
        void this.emit(owner, effect, { Network: { DownloadProgress: {
          download_id: id, completed_bytes: decimal(completed), total_bytes: total === null ? null : decimal(total),
        } } }).catch(error => { owner.failure ??= error; });
      }, context);
      let crc32 = result.crc32;
      const expected = owner.options.firmwareDownload;
      if (expected) {
        this.check(context);
        if (id !== expected.id || !this.ports.files) throw new BotaJsHostError('foreign_file_handle', owner.operation);
        if (result.file && result.file.fileId !== expected.handle.id) throw new BotaJsHostError('foreign_file_handle', owner.operation);
        const file = result.file ?? await this.ports.files.metadata(expected.handle, context);
        if ('crc32' in file && typeof file.crc32 === 'number') crc32 = file.crc32;
        this.check(context);
        const sha256Matched = expected.sha256 === undefined ? undefined
          : /^[0-9a-f]{64}$/i.test(expected.sha256) && expected.sha256.toLowerCase() === file.sha256?.toLowerCase();
        const valid = expected.size > 0 && file.durableUnits === String(expected.size) && sha256Matched !== false;
        reportFirmwareDiagnostic(this.ports, context, { stage: 'download_integrity', phase: valid ? 'completed' : 'failed',
          downloadId: id, fileId: /^[0-9a-f]{64}$/.test(expected.handle.id) ? expected.handle.id : undefined,
          firmwareVersion: diagnosticFirmwareVersion(owner.options.firmwareVerify?.version),
          crc32: Number.isInteger(crc32) && crc32 >= 0 && crc32 <= 0xffffffff
            ? '0x' + crc32.toString(16).padStart(8, '0').toUpperCase() : undefined,
          checkpointPhase: owner.loadedFirmwarePhase, expectedSize: expected.size, fileSize: file.durableUnits, sha256Matched });
        if (!valid) throw new BotaJsHostError('integrity_failed', owner.operation, true);
      }
      await this.emit(owner, effect, { Network: { DownloadCompleted: { download_id: id, crc32 } } });
    } else if (kind === 'Upload') {
      const id = decimal(fields.upload_id);
      await port.upload(id, string(fields.source), (completed, total) => {
        void this.emit(owner, effect, { Network: { UploadProgress: {
          upload_id: id, completed_bytes: decimal(completed), total_bytes: decimal(total),
        } } }).catch(error => { owner.failure ??= error; });
      }, context);
      await this.emit(owner, effect, { Network: { UploadCompleted: { upload_id: id } } });
    } else throw new BotaJsHostError(`missing_primitive:Network.${kind}`, owner.operation);
  }

  private async track<T>(owner: Owner, promise: Promise<T>): Promise<T> {
    owner.pending.add(promise);
    try { return await promise; } finally { owner.pending.delete(promise); }
  }

  private async finish(owner: Owner): Promise<void> {
    if (owner.finished) return;
    if (owner.cleaning) { await owner.settled; return; }
    owner.cleaning = true;
    if (owner.transferControl) await owner.transferControl.settled;
    // A direct BYO owner may have admitted a Stop/read control. Keep its lease
    // and abort listener until all submitted sideband IO actually settles.
    if (owner.kind === 'direct') while (owner.pending.size) {
      await Promise.allSettled([...owner.pending]);
    }
    for (const timer of owner.timers.values()) clearTimeout(timer);
    owner.timers.clear();
    const actions = [...owner.subscriptions.values()].map(subscription => () => subscription.remove());
    actions.push(...owner.cleanups.reverse());
    for (const action of actions) {
      try { await action(); } catch (error) { owner.cleanupFailure ??= error; }
    }
    owner.subscriptions.clear();
    owner.bleSubscriptions.clear();
    owner.removeExternalAbort?.();
    owner.finished = true;
    this.diagnostics?.finish(owner.generation);
    // Ownership is retained after uncertain cleanup; only final destruction may proceed.
    if (!owner.cleanupFailure && this.active === owner) this.active = undefined;
    const result = { notifications: owner.notifications };
    // The original firmware failure was reported by Notify. The app also
    // needs an explicit cleanup fault to retire a blocked BLE owner.
    if (owner.failure || owner.cleanupFailure) {
      let failure = owner.failure ?? owner.cleanupFailure;
      if (owner.operation === 'UpdateFirmware' && owner.failure && owner.cleanupFailure) {
        try {
          if ((owner.cleanupFailure as { code?: unknown }).code === 'cleanup_incomplete') failure = owner.cleanupFailure;
        } catch { /* A foreign error getter cannot prevent settlement. */ }
      }
      owner.reject(failure);
    } else if (owner.cancelling) owner.reject(new BotaJsHostError('operation_cancelled', owner.operation));
    else owner.resolve(result);
    owner.settle();
  }
}

function platformCode(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('platformCode' in error)) return null;
  const code = error.platformCode;
  if (typeof code === 'number' && Number.isSafeInteger(code)) return code.toString();
  if (typeof code === 'string' && /^-?(0|[1-9][0-9]{0,18})$/.test(code) &&
      BigInt(code) >= -9223372036854775808n && BigInt(code) <= 9223372036854775807n) return code;
  return null;
}
