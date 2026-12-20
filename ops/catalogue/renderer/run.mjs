import { writeFileSync, readFileSync } from 'node:fs';
import * as mf from 'miniflare';
import { renderPair } from '../publication/render-pair.mjs';

// The parent sends verified public inputs only. No credentials or bindings
// from the protected publisher are inherited by workerd.
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const { application, successor, recovery } = await renderPair(input, mf);
  const files = new Map();
  for (const packet of [application, ...successor, ...recovery]) {
    for (const [pin, bytes] of packet.files) files.set(pin, Buffer.from(bytes).toString('base64'));
  }
  const proof = ({ manifest, pin }) => ({ manifest, pin });
  writeFileSync(
    3,
    JSON.stringify({
      application: proof(application),
      successor: successor.map(proof),
      recovery: recovery.map(proof),
      files: Object.fromEntries(files),
    }),
  );
} catch {
  process.exitCode = 1;
}
