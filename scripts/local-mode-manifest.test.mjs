import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Local v1 stays opt-in and matches the Rust control frames and polling status', () => {
  const { localMode } = JSON.parse(read('protocol/compatibility/firmware-compatibility.json'));
  assert.equal(localMode?.manifest, 'protocol/manifest/local-mode-v1.json');
  assert.equal(localMode.rustFeature, 'local-mode');
  assert.equal(localMode.status, 'experimental');
  assert.equal(localMode.enabledByDefault, false);
  assert.equal(localMode.firmwareAdvertised, false);
  assert.deepEqual(localMode.publishedFacades, []);
  const profile = JSON.parse(read(localMode.manifest));
  assert.equal(profile.status, 'gated-prototype');

  const session = read('core/device-sdk-core/src/protocol/local_mode/session.rs');
  const workflow = read('core/device-sdk-core/src/protocol/local_mode/workflow.rs');
  const limits = Object.fromEntries([...session.matchAll(/const (\w+): usize = (\d+);/g)]
    .map(([, name, value]) => [name, Number(value)]));
  assert.equal(profile.headerBytes, limits.HEADER);
  assert.equal(profile.tagBytes, limits.TAG);
  assert.equal(profile.maximumBodyBytes, limits.MAX_BODY);
  assert.equal(profile.protocolVersion, Number(session.match(/wire\[\.\.2\] != \[(\d+), expected\]/)?.[1]));
  assert.equal(profile.successStatus, Number(workflow.match(/\[kind, (\d+), data @ \.\.\]/)?.[1]));
  assert.equal(profile.bindPollPendingStatus, Number(workflow.match(/reply != \[op, (0x[\da-f]+|\d+)\]/i)?.[1]));
  assert.equal(profile.bindOfferBytes + 2, Number(workflow.match(/self\.raw\(&\[op\], (\d+), read_end\)/)?.[1]));
});

test('Local retirement receipt is a gated experiment with a separate signing domain', () => {
  const { localMode } = JSON.parse(read('protocol/compatibility/firmware-compatibility.json'));
  const profile = JSON.parse(read(localMode.manifest)).retirement;
  const source = read('core/device-sdk-core/src/protocol/local_mode/workflow/retirement.rs');
  assert.equal(localMode.retirement.firmwareQualified, false);
  assert.equal(profile.commandAssignments, 'host-supplied');
  const candidate = JSON.parse(read(localMode.interopCandidate));
  assert.equal(profile.capability, candidate.flags.verifiedRetirement);
  assert.equal(profile.submit, candidate.reservations.retirement_submit);
  assert.equal(profile.query, candidate.reservations.retirement_query);
  assert.equal(profile.status, 'experimental-board-approval-required');
  assert.notEqual(profile.commitmentDomain, profile.resultDomain);
  assert.equal(profile.commitmentDomain, source.match(/OPERATION_DOMAIN: .* = b"([^"]+)"/)?.[1]);
  assert.equal(profile.resultDomain, source.match(/RESULT_DOMAIN: .* = b"([^"]+)"/)?.[1]);
  assert.equal(profile.resultBytes, Number(source.match(/RESULT_BYTES: usize = (\d+);/)?.[1]));
  assert.equal(profile.resultBytes, 3 + 64);
});
