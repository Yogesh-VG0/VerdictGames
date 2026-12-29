import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { inspectCertificate } from './check-public-tls.mjs';

const host = 'www.verdict.games';
const now = Date.parse('2026-12-29T00:00:00Z');
function simulate({event='secureConnect', authorized=true, expiry='Jan 05 00:00:00 2027 GMT'} = {}) {
  const socket = new EventEmitter();
  socket.authorized = authorized;
  socket.getPeerCertificate = () => ({valid_to:expiry});
  socket.destroy = () => { socket.destroyed = true; };
  return inspectCertificate(host, options => {
    assert.deepEqual(options, {host, servername:host, port:443, rejectUnauthorized:true, minVersion:'TLSv1.2'});
    queueMicrotask(() => socket.emit(event));
    return socket;
  }, () => now).finally(() => assert.equal(socket.destroyed, true));
}
test('checks the requested hostname without an HTTP request', async () => {
  assert.deepEqual(await simulate(), { host, days:7, expires:'2027-01-05T00:00:00.000Z' });
  assert.equal((await simulate({expiry:'Jan 04 23:59:59 2027 GMT'})).days, 6);
  assert.throws(() => inspectCertificate('other.invalid'), /Unexpected/);
});
test('rejects untrusted, expired, missing and interrupted handshakes', async () => {
  for (const change of [{authorized:false},{expiry:'invalid'},{expiry:new Date(now).toUTCString()},
    {event:'error'},{event:'close'}]) await assert.rejects(simulate(change), /unavailable/);
});
