import {
  diagnosticChecks,
  diagnosticGroups,
  id32,
  integer,
  safeSnapshotItem,
  safeTestResult,
  token,
} from './activeDiagnosticReport';
import {
  DiagnosticChannel,
  diagnosticCode,
  diagnosticError,
  fields,
  type DiagnosticProfile,
  type Fields,
} from './jsHost/activeDiagnosticChannel';

export type { DiagnosticProfile };
export { diagnosticGroups };
export const diagnosticScopes = ['snapshot.read', 'history.read', 'test.read', 'test.run'] as const;
export interface DiagnosticChallenge {
  challenge: string;
  methods: string[];
  scopes: readonly string[];
}
export interface DiagnosticAccess {
  profile: DiagnosticProfile;
  authorize(
    challenge: DiagnosticChallenge,
    signal: AbortSignal
  ): Promise<{ method: string; proof: string }>;
}
export interface DiagnosticSnapshot {
  capture_id: string;
  boot_id?: string;
  at_ms?: number;
  pages: number;
  received_pages: number[];
  partial: boolean;
  items: Fields[];
  issues: string[];
}
export interface DiagnosticTest {
  run_id: string;
  state: string;
  revision: number;
  pages: number;
  received_pages: number[];
  results: Fields[];
  overall: string;
  missing_checks: string[];
  read_utc: string;
}
export interface DiagnosticPrompt {
  prompt_id: string;
  check_id: string;
  instruction: string;
  remaining_ms: number;
}
function strings(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length > max || !v.every(token) || new Set(v).size !== v.length)
    throw diagnosticError('invalid_response');
  return v;
}
const validScope = (g: string) =>
  g === 'last_test'
    ? 'test.read'
    : ['events', 'counters', 'milestones', 'retention_stats'].includes(g)
      ? 'history.read'
      : 'snapshot.read';
const knownRunStates = [
  'running',
  'waiting_user',
  'cancelling',
  'completed',
  'cancelled',
  'interrupted',
];
export class ActiveDiagnosticSession {
  readonly removed = new Set<string>();
  readonly scopes = new Set<string>();
  groups: string[] = [];
  checks: string[] = [];
  prompt?: DiagnosticPrompt;
  lastRun?: DiagnosticTest;
  private runId?: string;
  private runDeadline = 0;
  private sessionUntil = 0;
  private idleMs = 60_000;
  private expiry?: ReturnType<typeof setTimeout>;
  private touch() {
    clearTimeout(this.expiry);
    const remaining = Math.min(this.idleMs, this.sessionUntil - Date.now());
    if (remaining <= 0) throw diagnosticError('expired');
    this.expiry = setTimeout(() => {
      void this.close().catch(() => {});
    }, remaining);
  }
  private selected: string[] = [];
  private promptUntil = 0;
  private maxChecks = 16;
  pollMs = 1000;
  private operation?: Promise<unknown>;
  private async request(op: number, data: Fields) {
    if (this.cleaned) throw diagnosticError('interrupted');
    if (this.opened) this.touch();
    try {
      return await this.channel.request(op, data);
    } catch (error) {
      if (this.opened && ['expired', 'revoked'].includes(diagnosticCode(error)))
        void this.close().catch(() => {});
      throw error;
    }
  }
  private completeCapture = false;
  private async exclusive<T>(work: () => Promise<T>) {
    this.checkOwner();
    if (this.cleaned || this.operation) throw diagnosticError('operation_in_progress');
    this.touch();
    const pending = work();
    this.operation = pending;
    try {
      return await pending;
    } finally {
      this.operation = undefined;
    }
  }
  private opened = false;
  private cleaned = false;
  private closing?: Promise<void>;

  constructor(
    private channel: DiagnosticChannel,
    private randomId: () => Promise<string>,
    private checkOwner: () => void,
    private signal: AbortSignal,
    private release: () => void
  ) {}
  async open(access: DiagnosticAccess) {
    await this.channel.attach();
    const hello = await this.request(1, {});
    if (
      !(hello.version === 1 || (Array.isArray(hello.versions) && hello.versions.includes(1))) ||
      typeof hello.challenge !== 'string' ||
      !/^[0-9a-f]{32}$/.test(hello.challenge)
    )
      throw diagnosticError('incompatible_firmware');
    if (hello.max_message_bytes !== undefined) {
      if (!integer(hello.max_message_bytes, 4096) || hello.max_message_bytes < 2)
        throw diagnosticError('incompatible_firmware');
      this.channel.setMaxBytes(hello.max_message_bytes);
    }
    const methods = strings(hello.auth_methods, 8);
    const challenge = { challenge: hello.challenge, methods, scopes: diagnosticScopes };
    if (!methods.length) throw diagnosticError('authorization_required');
    const controller = new AbortController();
    const abort = () => controller.abort();
    let stop!: () => void;
    const expired = new Promise<never>((_, reject) => {
      stop = () =>
        reject(diagnosticError(this.signal.aborted ? 'interrupted' : 'authorization_expired'));
      controller.signal.addEventListener('abort', stop, { once: true });
    });
    const timer = setTimeout(abort, 60_000);
    this.signal.addEventListener('abort', abort, { once: true });
    if (this.signal.aborted) abort();
    let authorization: Awaited<ReturnType<DiagnosticAccess['authorize']>>;
    try {
      authorization = await Promise.race([expired, access.authorize(challenge, controller.signal)]);
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
      controller.signal.removeEventListener('abort', stop);
      controller.abort();
    }
    this.checkOwner();
    if (
      this.signal.aborted ||
      !authorization ||
      !methods.includes(authorization.method) ||
      typeof authorization.proof !== 'string' ||
      !authorization.proof.length ||
      authorization.proof.length > 3500
    )
      throw diagnosticError('authorization_required');
    const accepted = await this.request(2, {
      method: authorization.method,
      proof: authorization.proof,
      scopes: [...diagnosticScopes],
    });
    this.opened = true;
    const duration = (value: unknown, limit: number) => {
      if (value === undefined) return limit;
      if (!integer(value) || value === 0) throw diagnosticError('expired');
      return Math.min(value, limit);
    };
    this.idleMs = duration(accepted.idle_ms, 60_000);
    this.sessionUntil = Date.now() + duration(accepted.ttl_ms, 600_000);
    this.touch();
    for (const scope of strings(accepted.scopes, 4)) {
      if (!diagnosticScopes.some((s) => s === scope)) throw diagnosticError('invalid_response');
      this.scopes.add(scope);
    }
    const caps = await this.request(3, {});
    this.groups = strings(caps.groups, 64).filter((g) => diagnosticGroups.includes(g));
    this.checks = strings(caps.checks, 64).filter((c) => diagnosticChecks.includes(c));
    if (integer(caps.max_checks, 16)) this.maxChecks = caps.max_checks;
    if (integer(caps.poll_ms, 30000) && caps.poll_ms >= 250) this.pollMs = caps.poll_ms;
  }

  capture(requested: readonly string[] = diagnosticGroups) {
    return this.exclusive(() => this.captureSnapshot(requested));
  }
  private async captureSnapshot(
    requested: readonly string[] = diagnosticGroups
  ): Promise<DiagnosticSnapshot> {
    if (this.cleaned || !this.opened || (this.runId && this.lastRun?.state !== 'completed'))
      throw diagnosticError('operation_in_progress');
    if (
      !requested.length ||
      requested.some((g) => !diagnosticGroups.includes(g)) ||
      new Set(requested).size !== requested.length
    )
      throw diagnosticError('invalid_groups');
    const capture_id = await this.randomId();
    const snapshot: DiagnosticSnapshot = {
      capture_id,
      pages: 0,
      received_pages: [],
      partial: false,
      items: [],
      issues: [],
    };
    const wanted = requested.filter((g) => this.groups.includes(g) && this.scopes.has(validScope(g)));
    const seen = new Set<string>();
    for (const group of requested) {
      if (!wanted.includes(group))
        snapshot.issues.push(
          group + ':' + (this.scopes.has(validScope(group)) ? 'not_supported' : 'denied')
        );
    }
    let captured = false;
    if (wanted.length)
      try {
        const manifest = await this.request(0x10, { capture_id, groups: wanted });
        if (
          manifest.capture_id !== capture_id ||
          !integer(manifest.pages, 64) ||
          !manifest.pages ||
          typeof manifest.boot_id !== 'string' ||
          !/^[0-9a-f]{16}$/.test(manifest.boot_id) ||
          !integer(manifest.at_ms)
        )
          throw diagnosticError('invalid_snapshot_manifest');
        captured = true;
        Object.assign(snapshot, {
          boot_id: manifest.boot_id,
          at_ms: manifest.at_ms,
          pages: manifest.pages,
          partial: manifest.partial === true,
        });
        for (let page = 0; page < snapshot.pages; page++) {
          try {
            const data = await this.request(0x11, { capture_id, page });
            if (
              data.capture_id !== capture_id ||
              data.page !== page ||
              data.pages !== snapshot.pages ||
              (data.boot_id !== undefined && data.boot_id !== snapshot.boot_id) ||
              !Array.isArray(data.items) ||
              data.items.length > wanted.length
            )
              throw diagnosticError('invalid_snapshot_page');
            const items = data.items.map((item) => safeSnapshotItem(item, this.removed));
            const groups = items.map((item) => String(item.group));
            if (
              groups.some((g) => !wanted.includes(g) || seen.has(g)) ||
              new Set(groups).size !== groups.length
            )
              throw diagnosticError('invalid_snapshot_page');
            for (const group of groups) seen.add(group);
            snapshot.items.push(...items);
            snapshot.received_pages.push(page);
          } catch (error) {
            const code = diagnosticCode(error);
            snapshot.issues.push('page_' + page + ':' + code);
            if (!['invalid_snapshot_page', 'invalid_snapshot_item', 'unavailable'].includes(code)) break;
          }
        }
      } catch (error) {
        snapshot.issues.push(diagnosticCode(error));
      } finally {
        if (captured)
          try {
            await this.channel.request(0x12, { capture_id });
          } catch (error) {
            snapshot.issues.push('release:' + diagnosticCode(error));
          }
      }
    for (const g of wanted) if (!seen.has(g)) snapshot.issues.push(g + ':missing');
    for (const item of snapshot.items)
      if (item.status !== 'ok') snapshot.issues.push(item.group + ':' + item.status);
    snapshot.partial ||= snapshot.issues.length > 0;
    this.completeCapture = captured && !snapshot.issues.some((reason) => reason.startsWith('release:'));
    return snapshot;
  }
  start(checks: readonly string[]) {
    return this.exclusive(() => this.startSelected([...checks]));
  }
  private async startSelected(checks: readonly string[]) {
    if (!this.scopes.has('test.run')) throw diagnosticError('denied');
    if (
      !this.completeCapture ||
      this.cleaned ||
      (this.runId && !['completed', 'cancelled', 'interrupted'].includes(this.lastRun?.state ?? ''))
    )
      throw diagnosticError('operation_in_progress');
    if (
      !checks.length ||
      checks.length > this.maxChecks ||
      new Set(checks).size !== checks.length ||
      checks.some((c) => !this.checks.includes(c))
    )
      throw diagnosticError('invalid_checks');
    const run_id = await this.randomId();
    this.runDeadline = Date.now() + 300_000;
    this.runId = run_id;
    this.selected = [...checks];
    this.prompt = undefined;
    this.lastRun = {
      run_id,
      state: 'running',
      revision: 0,
      pages: 0,
      received_pages: [],
      results: [],
      missing_checks: [...checks],
      overall: 'incomplete',
      read_utc: new Date().toISOString(),
    };
    try {
      const accepted = await this.request(0x20, { run_id, checks: [...checks] });
      if (accepted.run_id !== run_id) throw diagnosticError('invalid_response');
    } catch (error) {
      if (['busy', 'denied', 'not_supported'].includes(diagnosticCode(error))) {
        this.runId = undefined;
        this.lastRun = undefined;
      } else this.interrupt();
      throw error;
    }
    return this.lastRun;
  }
  readTest() {
    return this.exclusive(() => this.readProgress());
  }
  private async readProgress(): Promise<DiagnosticTest> {
    const run_id = this.runId;
    if (!run_id) throw diagnosticError('no_current_test');
    if (
      Date.now() >= this.runDeadline &&
      this.lastRun &&
      ['running', 'waiting_user'].includes(this.lastRun.state)
    ) {
      this.lastRun = { ...this.lastRun, state: 'cancelling' };
      await this.request(0x23, { run_id });
    }
    for (let pass = 0; pass < 3; pass++) {
      let revision = 0,
        pages = 1,
        state = 'running',
        prompt: DiagnosticPrompt | undefined;
      const results: Fields[] = [],
        received_pages: number[] = [];
      const seen = new Set<string>();
      for (let page = 0; page < pages; page++) {
        let data: Fields;
        try {
          data = await this.request(0x21, page ? { run_id, page, revision } : { run_id, page });
        } catch (error) {
          if (page && diagnosticCode(error) === 'revision_changed') break;
          if (received_pages.length) {
            this.lastRun = {
              run_id,
              state: 'running',
              revision,
              pages,
              received_pages,
              results,
              missing_checks: this.selected.filter((id) => !seen.has(id)),
              overall: 'incomplete',
              read_utc: new Date().toISOString(),
            };
            this.interrupt();
          }
          throw error;
        }
        if (
          data.run_id !== run_id ||
          data.page !== page ||
          !integer(data.revision) ||
          !integer(data.pages, 32) ||
          !data.pages ||
          !knownRunStates.includes(String(data.state)) ||
          !Array.isArray(data.results) ||
          data.results.length > this.maxChecks
        )
          throw diagnosticError('invalid_test_page');
        if (page && (revision !== data.revision || pages !== data.pages || state !== data.state)) break;
        revision = data.revision;
        pages = data.pages;
        state = String(data.state);
        for (const raw of data.results) {
          const result = safeTestResult(raw, this.removed);
          const id = String(result.check_id);
          if (!this.selected.includes(id) || seen.has(id)) throw diagnosticError('invalid_test_page');
          seen.add(id);
          results.push(result);
        }
        if (data.prompt) {
          const p = fields(data.prompt);
          if (
            prompt ||
            state !== 'waiting_user' ||
            !id32(p.prompt_id) ||
            !this.selected.includes(String(p.check_id)) ||
            typeof p.instruction !== 'string' ||
            p.instruction.length > 256 ||
            !integer(p.remaining_ms, 300000)
          )
            throw diagnosticError('invalid_test_prompt');
          prompt = {
            prompt_id: p.prompt_id,
            check_id: String(p.check_id),
            instruction: p.instruction,
            remaining_ms: p.remaining_ms,
          };
        }
        received_pages.push(page);
      }
      if (received_pages.length !== pages) continue;
      const terminal = state === 'completed';
      const failed = results.some((r) => r.status === 'failed' || r.status === 'error');
      const passed =
        results.length === this.selected.length && results.every((r) => r.status === 'passed');
      this.prompt = prompt;
      this.promptUntil = Date.now() + (prompt?.remaining_ms ?? 0);
      return (this.lastRun = {
        run_id,
        state,
        revision,
        pages,
        received_pages,
        results,
        missing_checks: this.selected.filter(
          (id) =>
            !results.some(
              (result) =>
                result.check_id === id &&
                !['pending', 'running', 'waiting_user'].includes(String(result.status))
            )
        ),
        overall: failed ? 'failed' : terminal && passed ? 'passed' : 'incomplete',
        read_utc: new Date().toISOString(),
      });
    }
    throw diagnosticError('revision_changed');
  }
  confirm(prompt_id: string, decision: 'pass' | 'fail' | 'skip') {
    return this.exclusive(() => this.confirmPrompt(prompt_id, decision));
  }
  private async confirmPrompt(prompt_id: string, decision: 'pass' | 'fail' | 'skip') {
    if (
      !this.runId ||
      this.prompt?.prompt_id !== prompt_id ||
      !['pass', 'fail', 'skip'].includes(decision) ||
      Date.now() >= this.promptUntil
    )
      throw diagnosticError('expired_prompt');
    this.prompt = undefined;
    await this.request(0x22, { run_id: this.runId, prompt_id, decision });
  }
  cancel() {
    return this.exclusive(() => this.cancelRun());
  }
  private async cancelRun() {
    if (!this.runId) throw diagnosticError('no_current_test');
    await this.request(0x23, { run_id: this.runId });
    return this.readProgress();
  }
  interrupt() {
    this.prompt = undefined;
    const t = this.lastRun;
    if (t && ['running', 'waiting_user', 'cancelling'].includes(t.state)) {
      const terminal = t.results.filter(
        (r) => !['pending', 'running', 'waiting_user'].includes(String(r.status))
      );
      this.lastRun = {
        ...t,
        state: 'interrupted',
        results: [
          ...terminal,
          ...this.selected
            .filter((id) => !terminal.some((r) => r.check_id === id))
            .map((check_id) => ({ check_id, status: 'interrupted' })),
        ],
        overall: 'incomplete',
      };
    }
  }
  close(): Promise<void> {
    if (!this.closing)
      this.closing = (async () => {
        this.cleaned = true;
        clearTimeout(this.expiry);
        const pending = this.operation;
        const run = this.lastRun;
        const cancel = run && ['running', 'waiting_user', 'cancelling'].includes(run.state);
        this.interrupt();
        this.channel.interruptRequest();
        try {
          if (pending) await pending.catch(() => {});
          if (this.opened && !this.signal.aborted) {
            try {
              if (cancel) await this.channel.request(0x23, { run_id: run.run_id });
            } finally {
              await this.channel.request(0x30, {});
            }
          }
        } finally {
          try {
            await this.channel.dispose();
          } finally {
            this.release();
          }
        }
      })();
    return this.closing;
  }
}
