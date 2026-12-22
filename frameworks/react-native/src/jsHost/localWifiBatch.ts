/** A candidate batch-scoped association owner. File receivers and credentials stay
 * operation scoped. This controller owns no Bota grant, token or recording data. */
export interface LocalWifiBatchScope {
  readonly accountBinding: string;
  readonly physicalGeneration: string;
  readonly peripheralId: string;
}
export interface LocalWifiBatchFile {
  readonly recording: string;
  readonly transportSession: string;
}
export interface LocalWifiAssociation<T> {
  readonly handle: T;
  /** A non-secret identity of the authenticated AP association, not its bearer token. */
  readonly associationId: string;
  readonly deadline: number;
  close(): Promise<void>;
}
interface Parked<T> {
  scope: LocalWifiBatchScope;
  previous: LocalWifiBatchFile;
  association: LocalWifiAssociation<T>;
}
const sameScope = (a: LocalWifiBatchScope, b: LocalWifiBatchScope) =>
  a.accountBinding === b.accountBinding && a.physicalGeneration === b.physicalGeneration && a.peripheralId === b.peripheralId;

/** Negotiated handoff only. Callers must still install a new signed grant and
 * verify PREPARED/READY before they open another recording's HTTP reader. */
export class LocalWifiBatchAssociation<T> {
  private parked?: Parked<T>;
  private active?: Parked<T>;
  private released = new WeakSet<LocalWifiAssociation<T>>();
  private closing?: Promise<void>;
  private failedRelease?: LocalWifiAssociation<T>;
  private retired = false;
  constructor(private readonly now: () => number) {}

  async park(scope: LocalWifiBatchScope, previous: LocalWifiBatchFile, association: LocalWifiAssociation<T>, evidence: {
    firmwareSupportsRollover: boolean;
    cloudReachable: boolean;
    readerDrained: boolean;
    localEofVerified: boolean;
    nextEligible: boolean;
    signal: AbortSignal;
  }): Promise<boolean> {
    // A duplicate or concurrent park is a caller error, not authority to close
    // an association already held by this batch. The rejected caller keeps ownership.
    if (this.parked || this.closing || this.failedRelease) throw new Error('local_wifi_batch_busy');
    if (this.released.has(association)) return false;
    if (this.active) {
      if (this.active.association !== association || !sameScope(this.active.scope, scope) ||
          this.active.previous.recording !== previous.recording || this.active.previous.transportSession !== previous.transportSession) {
        throw new Error('local_wifi_batch_stale_owner');
      }
      this.active = undefined;
    }
    if (this.retired || evidence.signal.aborted ||
        !evidence.firmwareSupportsRollover || !evidence.cloudReachable || !evidence.readerDrained ||
        !evidence.localEofVerified || !evidence.nextEligible ||
        !Number.isFinite(association.deadline) || !Number.isFinite(this.now()) || association.deadline <= this.now() || !association.associationId) {
      await this.release(association);
      return false;
    }
    this.parked = { scope: { ...scope }, previous: { ...previous }, association };
    return true;
  }

  async take(scope: LocalWifiBatchScope, next: LocalWifiBatchFile, evidence: {
    /** Affirmed by the protected protocol, never inferred from the SSID. */
    freshGrantAndReadyVerified: boolean;
    associationId: string;
    cloudReachable: boolean;
    signal: AbortSignal;
  }): Promise<LocalWifiAssociation<T> | undefined> {
    const old = this.parked;
    if (!old) {
      await this.closing;
      if (this.failedRelease) throw new Error('local_wifi_batch_cleanup_incomplete');
      return undefined;
    }
    // Remove the parked owner before awaiting any cleanup: there is exactly one claimant.
    this.parked = undefined;
    if (this.retired || evidence.signal.aborted || !evidence.freshGrantAndReadyVerified || !evidence.cloudReachable ||
        !sameScope(old.scope, scope) || old.previous.recording === next.recording ||
        old.previous.transportSession === next.transportSession ||
        evidence.associationId !== old.association.associationId || !Number.isFinite(this.now()) || old.association.deadline <= this.now()) {
      await this.release(old.association);
      return undefined;
    }
    this.active = { scope: { ...scope }, previous: { ...next }, association: old.association };
    return old.association;
  }

  /** Batch cancellation/retirement must drain before another association is admitted. */
  async close(): Promise<void> {
    this.retired = true;
    const old = this.parked ?? this.active;
    this.parked = undefined;
    this.active = undefined;
    if (old) await this.release(old.association);
    else if (this.closing) await this.closing;
    else if (this.failedRelease) await this.release(this.failedRelease);
  }

  private async release(association: LocalWifiAssociation<T>): Promise<void> {
    if (this.released.has(association)) return;
    const closing = Promise.resolve().then(() => association.close());
    this.closing = closing;
    try { await closing; this.released.add(association); this.failedRelease = undefined; }
    catch (error) { this.failedRelease = association; this.retired = true; throw error; }
    finally { if (this.closing === closing) this.closing = undefined; }
  }
}
