const firstCursor = '00000000-0000-0000-0000-000000000000';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const windowSize = 96;

export async function nextRegularCuratedList(read, slugs) {
  const [previous] = await read(tx => tx`
    SELECT metadata->>'list' AS slug
    FROM public.scheduler_runs
    WHERE job_name = 'seed-curated-lists' AND metadata->>'regularRotation' = 'true'
    ORDER BY started_at DESC, id DESC LIMIT 1
  `);
  return slugs[(slugs.indexOf(previous?.slug) + 1) % slugs.length];
}

export async function readCuratedCandidateWindow(read, list) {
  const [previous] = await read(tx => tx`
    SELECT metadata->>'candidateCursor' AS cursor
    FROM public.scheduler_runs
    WHERE job_name = 'seed-curated-lists' AND status = 'success' AND metadata->>'list' = ${list}
      AND metadata ? 'candidateCursor'
    ORDER BY started_at DESC LIMIT 1
  `);
  const cursor = previous?.cursor ?? firstCursor;
  if (!uuid.test(cursor)) throw new Error('Invalid curated candidate cursor');
  const rows = await read(tx => tx`
    SELECT id FROM public.games WHERE id > ${cursor}::uuid ORDER BY id LIMIT ${windowSize}
  `, true);
  return {
    ids: rows.map(row => row.id),
    nextCursor: rows.length === windowSize ? rows.at(-1).id : firstCursor,
  };
}
