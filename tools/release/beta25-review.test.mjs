import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { expectedReview, verifyDecision } from './beta25-review.mjs';

const env = { GITHUB_REPOSITORY_ID: '1350249290', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'bota-dev/app-sdk/.github/workflows/prepare-beta25-recovery.yml@refs/heads/main',
  GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', RECOVERY_SCOPE: 'pods-flutter',
  EVIDENCE_DIGEST: 'sha256:' + 'b'.repeat(64) };
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pub = { id: 'fixture', pem: keys.publicKey };
function receipt(claims) {
  const body = [{ alg: 'RS256', kid: pub.id, typ: 'JWT' }, claims]
    .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return body + '.' + sign('sha256', Buffer.from(body), keys.privateKey).toString('base64url');
}

test('new approval binds protected workflow, current run, observed scope and evidence', () => {
  const expected = expectedReview(env);
  const claims = { ...expected, iss: 'bota-slack-release-control', aud: 'bota-sdk-beta25-recovery-review',
    iat: 1000, exp: 1300, generation: 2, approvalId: 'fresh-decision' };
  const signed = receipt(claims);
  assert.deepEqual(verifyDecision(signed, pub, expected, 1001), { generation: 2, approvalId: 'fresh-decision' });
  for (const patch of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_SHA: 'c'.repeat(40) }, { RECOVERY_SCOPE: 'pods' },
    { EVIDENCE_DIGEST: 'd'.repeat(64) }]) {
    assert.throws(() => verifyDecision(signed, pub, expectedReview({ ...env, ...patch }), 1001));
  }
  assert.throws(() => verifyDecision(receipt({ ...claims, aud: 'bota-production-executor' }), pub, expected, 1001));
  assert.throws(() => verifyDecision(signed, pub, expected, 1300));
  assert.throws(() => expectedReview({ ...env, GITHUB_EVENT_NAME: 'push' }));
  assert.throws(() => expectedReview({ ...env, GITHUB_REF: 'refs/heads/test' }));
});
