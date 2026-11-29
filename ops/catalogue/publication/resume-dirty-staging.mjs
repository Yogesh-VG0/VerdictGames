import assert from "node:assert/strict";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readDirtyPublicProjectionPage } from "./read-dirty-public-projection.mjs";
import { stageDirtyCatalogue } from "./stage-dirty-catalogue.mjs";

const windowPages = 8;

function readJournal(path) {
  let bytes;
  try { bytes = readFileSync(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const { body, digest } = JSON.parse(bytes);
  assert.equal(migrationDigest(body), digest, "Staging journal is corrupt");
  return body;
}

function saveJournal(path, body) {
  const temporary = path + "." + randomUUID() + ".tmp";
  const file = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(file, JSON.stringify({ body, digest: migrationDigest(body) }));
    fsyncSync(file);
  } finally { closeSync(file); }
  renameSync(temporary, path);
}

/** One existing scheduled owner should run this for a given private journal.
 * No source acknowledgement happens here, including when all pages are staged.
 */
export async function resumeDirtyStaging({ sql, prior, priorDigest, journalPath,
  maxPages = 2, readPage = readDirtyPublicProjectionPage }) {
  assert.equal(migrationDigest(prior), priorDigest, "Certified projection baseline changed");
  assert.ok(Number.isInteger(maxPages) && maxPages > 0 && maxPages <= 4, "Invalid staging step budget");
  const saved = readJournal(journalPath);
  if (saved) {
    assert.equal(saved.priorDigest, priorDigest, "Journal belongs to another baseline");
    assert.equal(saved.start, prior.before, "Journal starts at another source checkpoint");
  }
  // Replace an invalidated snapshot only on a subsequent admitted invocation.
  const journal = saved && !saved.restartRequired ? saved : { priorDigest, start: prior.before, before: null, pages: [] };
  assert.ok(journal.pages.length <= windowPages, "Staging journal exceeds the window budget");
  for (let step = 0; step < maxPages && journal.pages.length < windowPages && !journal.pages.at(-1)?.complete; step++) {
    const previous = journal.pages.at(-1);
    const page = await readPage(sql, { start: journal.start, before: journal.before, cursor: previous?.cursor ?? null });
    if (!page) {
      if (journal.before) saveJournal(journalPath, { ...journal, restartRequired: true });
      return { outcome: "source-not-fenced", before: journal.before, completedPages: journal.pages.length };
    }
    assert.ok(page.start === journal.start && (!journal.before || page.before === journal.before) &&
      page.ids.length <= 100 && Buffer.byteLength(JSON.stringify(page)) <= 2_000_000, "Staging page changed fence or exceeded budget");
    if (!page.complete) assert.notDeepEqual(page.cursor, previous?.cursor ?? null, "Cursor did not advance");
    journal.before = page.before;
    journal.pages.push(page);
    saveJournal(journalPath, journal);
  }
  if (!journal.pages.at(-1)?.complete) return {
    outcome: journal.pages.length === windowPages ? "window-budget-exceeded" : "checkpointed",
    before: journal.before, completedPages: journal.pages.length,
  };

  const records = new Map();
  for (const page of journal.pages) {
    for (const id of page.ids) {
      const record = { id, game: page.games.find(row => row.id === id) ?? null,
        players: page.players.filter(row => row.game_id === id), mobile: page.mobile.filter(row => row.game_id === id) };
      if (records.has(id)) assert.deepEqual(record, records.get(id), "Same game was projected differently within a fixed window");
      records.set(id, record);
    }
  }
  const all = [...records.values()];
  const delta = { start: journal.start, before: journal.before, ids: all.map(row => row.id),
    games: all.flatMap(row => row.game ? [row.game] : []),
    players: all.flatMap(row => row.players), mobile: all.flatMap(row => row.mobile) };
  return { outcome: "staged", ...stageDirtyCatalogue(prior, delta, priorDigest, windowPages * 100) };
}
