import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validSourceBinding } from './read-dirty-public-projection.mjs';

export const campaignInstallPaths = [
  'supabase/migrations/20261128201800_capture_catalogue_publication.sql',
  'ops/catalogue/publication/catalogue-dirty-capture.sql',
  'ops/catalogue/transactions/guarded-source-mutations.sql',
  'ops/catalogue/publication/catalogue-observation-outbox-batch.sql',
];

function campaignFoundation(inputs, binding) {
  assert.ok(validSourceBinding(binding) && inputs.length === campaignInstallPaths.length, 'Invalid campaign source or SQL inventory');
  const stages = inputs.map(sql => {
    const controls = sql.match(/^(?:BEGIN|COMMIT);\s*$/gm);
    assert.equal(controls?.length, 2, 'SQL stage must have exactly one top-level transaction');
    assert.match(sql.trimEnd(), /\nCOMMIT;$/);
    return sql.replace(/^BEGIN;\s*$/m, '').replace(/\nCOMMIT;\s*$/, '');
  });
  return `BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
${stages.join('\n\n')}

CREATE ROLE catalogue_projection_capture NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT catalogue_projection_reader TO catalogue_projection_capture WITH INHERIT FALSE, SET TRUE;
`;
}

function startCampaign(binding) {
  assert.ok(validSourceBinding(binding), 'Invalid campaign source');
  return `INSERT INTO catalogue_dirty.source_authority (singleton, project_ref, authority)
  VALUES (true, '${binding.projectRef}', '${binding.authority}');
INSERT INTO catalogue_dirty.publisher_checkpoint (singleton, acknowledged_before)
  VALUES (true, catalogue_dirty.settled_before());
SELECT acknowledged_before::text AS campaign_start, catalogue_source.read_publication_head()::text AS initial_outbox_head
  FROM catalogue_dirty.publisher_checkpoint WHERE singleton;
COMMIT;
`;
}

export function buildCampaignInstall(inputs, binding) {
  return campaignFoundation(inputs, binding) + startCampaign(binding);
}

const phaseSql = name => readFileSync(new URL(`./catalogue-campaign-${name}.sql`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

export function buildDormantCampaignInstall(inputs, binding) {
  return campaignFoundation(inputs, binding) + phaseSql('dormant') + 'COMMIT;\n';
}

export function buildCaptureOnlyActivation(binding) {
  return phaseSql('enable-capture') + startCampaign(binding);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [checkout, commit, projectRef, authority, output, mode = 'active'] = process.argv.slice(2);
  assert.ok(checkout && /^[a-f0-9]{40}$/.test(commit ?? '') && output, 'Pin a reviewed commit and supply a new SQL path');
  assert.ok(['active', 'dormant', 'capture-only'].includes(mode), 'Unknown installer phase');
  const binding = { projectRef, authority };
  const inputs = campaignInstallPaths.map(path => execFileSync('git',
    ['-C', checkout, 'show', `${commit}:${path}`], { encoding: 'utf8', maxBuffer: 1_048_576 }));
  const sql = mode === 'capture-only' ? buildCaptureOnlyActivation(binding) :
    (mode === 'dormant' ? buildDormantCampaignInstall : buildCampaignInstall)(inputs, binding);
  writeFileSync(output, sql, { flag: 'wx', mode: 0o600 });
  console.log(createHash('sha256').update(sql).digest('hex'));
}
