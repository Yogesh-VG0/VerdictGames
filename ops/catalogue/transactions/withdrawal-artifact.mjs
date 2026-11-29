import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const hash = data => createHash('sha256').update(data).digest('hex');

// The renderer/extractor must independently supply the entire route inventory
// and every game UUID embedded in each verified payload. Manifest claims alone
// cannot prove withdrawal, even when every listed checksum matches.
export function createVisibilityArtifactVerifier({ requiredPaths, readBytes, embeddedGameIds }) {
  return async (artifact, state) => {
    const required = new Set(await requiredPaths(state));
    if (!required.size || !Array.isArray(artifact?.entries) || artifact.entries.length !== required.size) {
      throw new Error('Incomplete visibility artifact route inventory');
    }
    const denied = new Set(state.denied);
    const entries = [];
    for (const { path, sha256 } of artifact.entries) {
      if (!required.delete(path) || !digest.test(sha256 ?? '')) {
        throw new Error('Unexpected, duplicate, or invalid visibility artifact route');
      }
      const bytes = await readBytes(artifact, path);
      if (hash(bytes) !== sha256) throw new Error('Visibility artifact byte checksum mismatch');
      const gameIds = [...new Set(await embeddedGameIds(path, bytes))].sort();
      if (!gameIds.every(id => typeof id === 'string' && uuid.test(id) && !denied.has(id))) {
        throw new Error('Visibility artifact contains an invalid or withdrawn game identity');
      }
      entries.push([path, sha256, gameIds]);
    }
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const manifestSha256 = hash(JSON.stringify(entries));
    const generation = hash(JSON.stringify([state.epoch, manifestSha256]));
    return { generation, manifestSha256 };
  };
}
