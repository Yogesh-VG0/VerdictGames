import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import fs from 'node:fs';
const dir = process.env.VERDICT_TEST_SUPABASE_WORKDIR;
assert.match(fs.readFileSync(dir + '/supabase/config.toml', 'utf8'), /^project_id = "vg_accept_dec13"/m);
const status = JSON.parse(
  execFileSync(
    process.platform === 'win32' ? 'supabase.exe' : 'supabase',
    ['status', '--workdir', dir, '-o', 'json'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ),
);
const url = new URL(status.DB_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '55322');
const sql = postgres(url.href, { max: 1, onnotice: () => {} });
try {
  const db = new DatabaseSync(process.argv[2], { readOnly: true });
  const rows = db
    .prepare('select detail from game order by rank')
    .all()
    .map((g) => JSON.parse(g.detail))
    .filter(isPublicContentAllowed);
  db.close();
  const cols =
    await sql`select column_name from information_schema.columns where table_schema='public' and table_name='games' and is_generated='NEVER'`;
  const keys = cols
    .map((c) => c.column_name)
    .filter(
      (k) =>
        Object.hasOwn(rows[0], k) &&
        !k.startsWith('explore_') &&
        !['is_featured_manual', 'is_trending_manual', 'is_adult'].includes(k),
    );
  await sql.begin(async (tx) => {
    const [count] = await tx`select count(*) from public.games`;
    assert.equal(+count.count, 0, 'Requires an empty disposable games table');
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      await tx`insert into public.games (${tx(keys)}) select ${tx(keys)} from jsonb_populate_recordset(null::public.games,${tx.json(chunk)}::jsonb)`;
    }
  });
  console.log('Disposable public rows', rows.length);
} catch (error) {
  console.error(error.code, error.message.slice(0, 180));
  process.exitCode = 1;
} finally {
  await sql.end();
}
