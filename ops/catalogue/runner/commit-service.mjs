import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { restoreSource, sealSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';
import { committedService } from './service.mjs';
import { authorizeSlot } from './trial-policy.mjs';
import assert from 'node:assert/strict';

const env = process.env;
try {
  const source = restoreSource(readFileSync('source.enc'), env.SOURCE_KEY);
  let service = source.service;
  if (env.SERVICE_RUN === 'true') {
    authorizeSlot(env);
    const receipt = JSON.parse(readFileSync('private-rehearsal.json'));
    service = committedService(source, receipt, env);
    assert.ok(service.expires > Date.now() + 3 * 3600000);
    const data = sealSource({ ...source, service }, env.SOURCE_KEY);
    assert.deepEqual(restoreSource(data, env.SOURCE_KEY).service, service);
    writeFileSync('source.enc', data);
    if (['stage-v1','paired-v1'].includes(env.RETAINED_ORIGIN))
      writeFileSync('verified-service.json',JSON.stringify(service),{flag:'wx',mode:0o600});
  }
  if (service) {
    assert.equal(service.expires, service.capturedAt + 21600000);
    assert.ok(Number.isSafeInteger(service.capturedAt) && service.capturedAt <= Date.now());
    writeFileSync('service-clock.json', JSON.stringify({capturedAt:service.capturedAt,
      expires:service.expires, generation:service.generation, run:service.run}), {flag:'wx'});
    appendFileSync(env.GITHUB_OUTPUT, 'captured=' + service.capturedAt + '\n');
  }
} catch {
  console.error('Unable to bind the verified service to the checkpoint');
  process.exitCode = 1;
}
