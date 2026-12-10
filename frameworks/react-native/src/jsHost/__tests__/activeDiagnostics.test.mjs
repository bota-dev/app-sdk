import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './loadSource.mjs';

const { ActiveDiagnosticSession } = loadSource('../activeDiagnostics.ts');
const { DiagnosticChannel } = loadSource('activeDiagnosticChannel.ts');
const { safeSnapshotItem } = loadSource('../activeDiagnosticReport.ts');
const { createGeneratedJsCore } = loadSource('core.ts');
const fault = (code) => Object.assign(new Error(code), { code });
const access = { authorize: async () => ({ method: 'local', proof: 'fixture' }) };

function fixture(t, reply, granted = ['snapshot.read', 'test.run']) {
  const calls = [],
    controller = new AbortController();
  let next = 0,
    retired = 0;
  const channel = {
    async attach() {},
    interruptRequest() {},
    async dispose() {},
    async request(op, body) {
      calls.push(op);
      if (op === 1) return { version: 1, challenge: 'a'.repeat(32), auth_methods: ['local'] };
      if (op === 2) return { scopes: granted };
      if (op === 3) return { groups: ['power', 'basic', 'events'], checks: ['battery', 'display'] };
      if (op === 16) return { ...body, pages: 2, at_ms: 100, boot_id: '0'.repeat(16) };
      if (op === 18 || op === 35 || op === 48) return {};
      if (op === 32) return { run_id: body.run_id, state: 'running' };
      return reply(op, body, controller);
    },
  };
  const session = new ActiveDiagnosticSession(
    channel,
    async () => (++next).toString(16).padStart(32, '0'),
    () => {
      if (controller.signal.aborted) throw fault('interrupted');
    },
    controller.signal,
    () => {
      retired++;
    }
  );
  t.after(() => session.close());
  return {
    session,
    calls,
    controller,
    get retired() {
      return retired;
    },
  };
}
const page = (arg) => ({
  ...arg,
  pages: 2,
  items: [{ group: arg.page ? 'basic' : 'power', at_ms: 100, status: 'ok', values: {} }],
});

test('freeze retains a verified first page and records denied history and the missing group', async (t) => {
  const f = fixture(t, (_op, b) => {
    if (b.page) throw fault('interrupted');
    return page(b);
  });
  await f.session.open(access);
  const result = await f.session.capture(['power', 'basic', 'events']);
  assert.deepEqual(result.received_pages, [0]);
  assert.deepEqual(
    result.items.map((i) => i.group),
    ['power']
  );
  assert.ok(result.issues.includes('events:denied'));
  assert.ok(result.issues.includes('basic:missing'));
  assert.ok(result.issues.includes('page_1:interrupted'));
  assert.equal(result.partial, true);
});

test('restarts GET_TEST at page zero on revision change and preserves failed results on exit', async (t) => {
  let revision = 1;
  const f = fixture(t, (op, b) => {
    if (op === 17) return page(b);
    if (b.page === 1 && revision === 1) {
      revision++;
      throw fault('revision_changed');
    }
    return {
      ...b,
      revision,
      pages: 2,
      state: 'running',
      results: b.page ? [] : [{ check_id: 'battery', status: 'failed' }],
    };
  });
  await f.session.open(access);
  await f.session.capture(['power', 'basic']);
  await f.session.start(['battery', 'display']);
  const run = await f.session.readTest();
  assert.deepEqual(run.received_pages, [0, 1]);
  assert.equal(run.revision, 2);
  await f.session.close();
  assert.deepEqual(f.calls.slice(-2), [35, 48]);
  assert.equal(f.retired, 1);
  assert.deepEqual(
    f.session.lastRun.results.map((r) => r.status),
    ['failed', 'interrupted']
  );
  assert.equal(f.session.lastRun.state, 'interrupted');
});

test('aborting during authorization settles even if the authority ignores cancellation', async (t) => {
  const f = fixture(t, () => assert.fail());
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = f.session.open({
    authorize: () => {
      started();
      return new Promise(() => {});
    },
  });
  await ready;
  f.controller.abort();
  await assert.rejects(pending, { code: 'interrupted' });
  assert.deepEqual(f.calls, [1]);
});

test('report redaction does not echo unknown keys or excluded nested values', () => {
  const dropped = new Set();
  const item = safeSnapshotItem(
    {
      group: 'ble',
      status: 'ok',
      at_ms: 1,
      confidential_company: 'x',
      values: { rssi_dbm: -48, ssid: 'private', ConfidentialName: 'private' },
    },
    dropped
  );
  assert.deepEqual(item.values, { rssi_dbm: -48 });
  assert.deepEqual([...dropped].sort(), ['ssid', 'unrecognized_field']);
});

test('reply retries keep the same transaction and byte-identical frames', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const core = createGeneratedJsCore(),
    deliveries = [],
    signal = new AbortController();
  let notify,
    tid = 0,
    ack;
  const entered = new Promise((resolve) => {
    ack = resolve;
  });
  const channel = new DiagnosticChannel(
    {
      deviceId: 'fixture',
      mtu: 23,
      check() {},
      nextTx: () => ++tid,
      queue: (run) => run({ signal: signal.signal }),
      gatt: (_context, run) => run(),
      cleanupFailed() {},
      codec: core.codec.bind(core),
      ble: {
        async hasDiagnosticPair() {
          return true;
        },
        async ensureSecure() {},
        async subscribe(_address, fn) {
          notify = fn;
          return { async remove() {} };
        },
        async write(_addr, bytes) {
          deliveries.push(Buffer.from(bytes));
          if (deliveries.length === 1) ack();
          if (deliveries.length === 2) {
            const h = Buffer.from(bytes.subarray(0, 14)),
              body = Buffer.from('{"ok":true}');
            const { crc32 } = await import('node:zlib');
            h[1] |= 128;
            h.writeUInt16LE(body.length, 8);
            h.writeUInt32LE(crc32(body), 10);
            notify(Buffer.concat([h, body]));
          }
        },
      },
    },
    {
      service: 'b07a0007-0000-1000-8000-00805f9b34fb',
      request: 'b07a0007-0003-1000-8000-00805f9b34fb',
      response: 'b07a0007-0004-1000-8000-00805f9b34fb',
    }
  );
  t.after(async () => {
    await channel.dispose();
    core.dispose();
  });
  await channel.attach();
  const request = channel.request(1, {});
  await entered;
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5000);
  assert.deepEqual(await request, {});
  assert.equal(tid, 1);
  assert.deepEqual(deliveries[0], deliveries[1]);
});
