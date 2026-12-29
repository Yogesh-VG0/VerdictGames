import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localDatabaseContainer } from './local-database-container.mjs';

test('use the selected verification project or fail before invoking Docker', t => {
  const root = mkdtempSync(join(tmpdir(), 'verification-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'supabase');
  mkdirSync(folder);
  const config = join(folder, 'config.toml');
  assert.throws(() => localDatabaseContainer(root), /ENOENT/);
  writeFileSync(config, 'project_id = "fixture-1"\r\n[db]\r\nport = 54322\r\n');
  assert.equal(localDatabaseContainer(root), 'supabase_db_fixture-1');
  for (const invalid of ['../other', 'fixture --privileged', '']) {
    writeFileSync(config, 'project_id = "' + invalid + '"');
    assert.throws(() => localDatabaseContainer(root), /identity/);
  }
  writeFileSync(config, 'project_id = "one"\nproject_id = "two"');
  assert.throws(() => localDatabaseContainer(root), /identity/);
});
