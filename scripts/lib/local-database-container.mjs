import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Only used after the caller verifies a local Docker socket. An explicit
// verification workdir must never silently fall back to another checkout.
export function localDatabaseContainer(workdir = process.env.VERDICT_TEST_SUPABASE_WORKDIR) {
  const config = readFileSync(resolve(workdir || '.', 'supabase/config.toml'), 'utf8');
  const projects = [...config.matchAll(/^project_id\s*=\s*"([A-Za-z0-9_-]+)"\s*$/gm)];
  if (projects.length !== 1) throw new Error('Local Supabase project identity is unavailable');
  return 'supabase_db_' + projects[0][1];
}
