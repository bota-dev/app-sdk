import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const unit = 'app-sdk-beta25-recovery';
const repositoryId = '1350249290';
const source = '7b103f0ef269618ca989b804336cdc0013fbe696';
const audience = 'bota-sdk-beta25-recovery-review';

export function expectedReview(env) {
  assert.equal(env.GITHUB_REPOSITORY_ID, repositoryId);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_REF, 'bota-dev/app-sdk/.github/workflows/prepare-beta25-recovery.yml@refs/heads/main');
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
  assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]*$/);
  assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9][0-9]*$/);
  assert.ok(['pods-flutter', 'pods', 'flutter'].includes(env.RECOVERY_SCOPE));
  const evidence = env.EVIDENCE_DIGEST.replace(/^sha256:/, '');
  assert.match(evidence, /^[a-f0-9]{64}$/);
  return { unit, repositoryId, sha: source, target: 'prod', runId: env.GITHUB_RUN_ID,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT), candidateId: [unit, repositoryId, env.GITHUB_RUN_ID,
      env.GITHUB_RUN_ATTEMPT, env.GITHUB_SHA, env.RECOVERY_SCOPE, evidence].join(':') };
}

export function verifyDecision(receipt, publicKey, expected, now) {
  assert.equal(typeof receipt, 'string');
  assert.ok(receipt.length < 16384);
  const parts = receipt.split('.');
  assert.ok(parts.length === 3 && parts.every(p => /^[a-zA-Z0-9_-]+$/.test(p)));
  const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
  assert.deepEqual(header, { alg: 'RS256', kid: publicKey.id, typ: 'JWT' });
  assert.ok(verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), publicKey.pem,
    Buffer.from(parts[2], 'base64url')), 'invalid review signature');
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
  for (const [key, value] of Object.entries(expected)) assert.equal(claims[key], value, key);
  assert.equal(claims.aud, audience);
  assert.equal(claims.iss, 'bota-slack-release-control');
  assert.ok(Number.isSafeInteger(claims.iat) && Number.isSafeInteger(claims.exp) && claims.iat <= now + 30
    && claims.exp > now && claims.exp > claims.iat && claims.exp - claims.iat <= 300);
  assert.match(claims.approvalId, /^[a-zA-Z0-9-]{1,128}$/);
  assert.ok(Number.isSafeInteger(claims.generation) && claims.generation > 0);
  return { approvalId: claims.approvalId, generation: claims.generation };
}

async function main() {
  const expected = expectedReview(process.env);
  const policy = JSON.parse(await readFile(new URL('../../release/slack-production-policy.json', import.meta.url)));
  assert.ok(policy.enabled && policy.repositoryId === repositoryId && policy.unit === 'app-sdk-prod');
  const tokenUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  assert.equal(tokenUrl.protocol, 'https:');
  assert.ok(tokenUrl.hostname.endsWith('.actions.githubusercontent.com'));
  tokenUrl.searchParams.set('audience', 'bota-slack-release-control');
  const endpoint = new URL('/executions/claim', policy.endpoint);
  assert.equal(endpoint.protocol, 'https:');
  for (let poll = 0; poll < 120; poll++) {
    const token = await fetch(tokenUrl, { redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
    assert.equal(token.status, 200, 'GitHub OIDC unavailable');
    const { value } = await token.json();
    assert.ok(typeof value === 'string' && value.length > 0 && value.length < 16384);
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json' },
      body: JSON.stringify({ unit, candidateId: expected.candidateId }) });
    if (response.status === 202) {
      await sleep(30000);
      continue;
    }
    assert.equal(response.status, 200, 'Fresh Slack review unavailable, rejected or superseded');
    const { receipt } = await response.json();
    const decision = verifyDecision(receipt, policy.publicKey, expected, Math.floor(Date.now() / 1000));
    await appendFile(process.env.GITHUB_STEP_SUMMARY, 'Fresh Slack approval: ' + decision.approvalId +
      ' (generation ' + decision.generation + '). Scope: ' + process.env.RECOVERY_SCOPE + '. No registry writes.\n');
    return;
  }
  throw new Error('Fresh Slack review timed out');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
