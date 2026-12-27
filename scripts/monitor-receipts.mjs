// Evaluate local receipt evidence only. Never sends messages or changes subscriptions.
// Input JSON: {monitor: 'catalogue'|'public', observedAt, runs, previous?}.
// Capture with gh run list --workflow <name>-health.yml --event schedule --branch main
// --limit 12 --json workflowDatabaseId,event,headBranch,databaseId,createdAt,updatedAt,conclusion,status,attempt
import { readFileSync } from 'node:fs';
import { monitorReceipts } from './lib/monitor-receipts.mjs';

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  console.log(JSON.stringify(monitorReceipts(input)));
} catch {
  console.error('Cannot evaluate monitoring receipts. Preserve the prior incident state.');
  process.exitCode = 1;
}
