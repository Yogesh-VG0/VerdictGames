import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// This confirms read access only. The owner verifies the editor grant and
// absence of broader policies in the dashboard. Never issue a test write.
export async function checkAccess(env, send = fetch) {
  const slots = env.SLOTS.split(',').sort();
  if (createHash('sha256').update(slots.join(',')).digest('hex') !==
      'b1717c9ece6fdd25cf440d7f338457c899e88b1bc244962f6d546d69fe9d8aab')
    throw new Error('Unexpected private slots');
  const { accountId, workerName } = JSON.parse(env.CONFIG);
  const token = env.WORKER_TOKEN.trim();
  if (!/^[a-f0-9]{32}$/.test(accountId) || !token || workerName !== 'verdictgames-offline-scoped-preview')
    throw new Error('Invalid publisher configuration');
  const services = ['account', 'origin', 'owner', 'search', 'explore', 'shell'];
  const names = [workerName, 'verdictgames-held-9a158de8-gateway', 'verdictgames-shared-catalogue-admission',
    ...slots.flatMap(id => services.map(role => 'verdictgames-r' + id + '-' + role))];
  for (const [index, name] of names.entries()) {
    const url = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + name + '/deployments';
    const response = await send(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token } });
    if (!response.ok) throw new Error('Deployment ' + (index + 1) + ' HTTP ' + response.status);
    const data = await response.json();
    const versions = data.result?.deployments?.[0]?.versions;
    if (data.success !== true || !Array.isArray(versions) || versions.length !== 1 ||
        versions[0].percentage !== 100 || !/^[a-f0-9-]{36}$/.test(versions[0].version_id))
      throw new Error('Unexpected deployment at position ' + (index + 1));
  }
  return names.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log('Authenticated deployment reads:', await checkAccess(process.env));
  } catch (error) {
    console.error(/^Deployment \d+ HTTP \d{3}$/.test(error.message) ? error.message : 'Scoped deployment readback failed');
    process.exitCode = 1;
  }
}
