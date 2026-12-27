import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForOwnedSpecsChecks } from './wait-owned-spec-checks.mjs';

const commit = 'a'.repeat(40);
const complete = () => ['Validate Specs', 'Dependency licenses', 'Scan'].map((name, index) => ({
  id: index + 1, name, head_sha: commit, app: { slug: 'github-actions' }, status: 'completed', conclusion: 'success',
}));
const response = check_runs => new Response(JSON.stringify({ total_count: check_runs.length, check_runs }));

test('publication waits for every exact-commit registry check before advancing main', async () => {
  let calls = 0;
  const fetchImpl = async (url, options) => {
    assert.equal(url, `https://api.github.com/repos/bota-dev/app-sdk/commits/${commit}/check-runs?filter=latest&per_page=100`);
    assert.equal(options.redirect, 'error');
    return response(++calls === 1 ? complete().slice(0, 2) : complete());
  };
  assert.equal((await waitForOwnedSpecsChecks({ commit, fetchImpl, sleep: async () => {}, maxAttempts: 2 })).commit, commit);
  assert.equal(calls, 2);
});

test('failed, skipped and substituted checks cannot authorize publication', async () => {
  for (const conclusion of ['failure', 'skipped', 'neutral', 'cancelled', 'timed_out', 'action_required']) {
    const checks = complete(); checks[0].conclusion = conclusion;
    await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: async () => response(checks), maxAttempts: 1 }));
  }
  for (const change of [{ head_sha: 'b'.repeat(40) }, { app: { slug: 'other-app' } }]) {
    const checks = complete(); Object.assign(checks[0], change);
    await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: async () => response(checks), maxAttempts: 1 }));
  }
});

test('checks that run twice for one commit authorize publication only when every copy passed', async () => {
  // Opening the Specs PR during the wait starts the same checks a second time.
  const twice = () => [...complete(), ...complete()];
  assert.equal((await waitForOwnedSpecsChecks({ commit, fetchImpl: async () => response(twice()), maxAttempts: 1 })).commit, commit);
  for (const copy of [0, 3]) {
    for (const change of [{ conclusion: 'failure' }, { conclusion: 'cancelled' }, { head_sha: 'b'.repeat(40) }, { app: { slug: 'other-app' } }]) {
      const checks = twice(); Object.assign(checks[copy], change);
      await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: async () => response(checks), maxAttempts: 1 }), /Validate Specs/);
    }
    let calls = 0;
    const fetchImpl = async () => {
      const checks = twice();
      if (++calls === 1) Object.assign(checks[copy], { status: 'in_progress', conclusion: null });
      return response(checks);
    };
    await waitForOwnedSpecsChecks({ commit, fetchImpl, sleep: async () => {}, maxAttempts: 2 });
    assert.equal(calls, 2);
  }
});

test('lookup uncertainty and invalid commits fail closed without promoting a branch', async () => {
  for (const status of [403, 404, 429, 500]) {
    await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: async () => new Response('', { status }), maxAttempts: 1 }));
  }
  await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: async () => response([]), maxAttempts: 1 }));
  await assert.rejects(waitForOwnedSpecsChecks({ commit: '../main', fetchImpl: async () => assert.fail('invalid input reached network') }));
});

test('a rate-limited lookup waits for the limit to reset instead of failing the release', async () => {
  const waits = [];
  let calls = 0;
  const limited = new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000' } });
  const fetchImpl = async () => (++calls === 1 ? limited : response(complete()));
  const result = await waitForOwnedSpecsChecks({ commit, fetchImpl, sleep: async ms => { waits.push(ms); }, now: () => 400_000, maxAttempts: 2 });
  assert.equal(result.commit, commit);
  assert.deepEqual(waits, [600_000]);
  const throttled = async () => new Response('', { status: 429, headers: { 'retry-after': '5' } });
  await assert.rejects(waitForOwnedSpecsChecks({ commit, fetchImpl: throttled, sleep: async () => {}, maxAttempts: 2 }), /did not complete/);
});
