import { readFileSync } from 'node:fs';
import { inspectHydration } from './browser-proof.mjs';

// The probe sends the two authorized HTML responses on stdin. Never write
// them to a checkpoint, log or artifact. No Cloudflare token reaches Chrome.
try {
  const { pages, receipt, directory } = JSON.parse(readFileSync(0, 'utf8'));
  const proof = await inspectHydration(pages, receipt, directory, readFileSync('service-client.json'));
  process.stdout.write(JSON.stringify(proof));
} catch {
  process.exitCode = 1;
}
