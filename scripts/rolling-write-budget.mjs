// node scripts/rolling-write-budget.mjs < team-meter.json
// Input is an array of independent meter configurations. No network access.
import { readFileSync } from 'node:fs';
import { rollingWriteBudget } from './lib/rolling-write-budget.mjs';
const inputs = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
console.log(JSON.stringify(inputs.map(rollingWriteBudget), null, 2));
