const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const digest = /^[0-9a-f]{64}$/;

const find = 'SELECT * FROM visibility_command WHERE command_id = ?';

// Use the D1 binding itself, which targets primary unless a replica-eligible
// session is deliberately opened. Serving requires the same source of truth.
export function createWithdrawalLedger(db) {
  const stmt = (sql, ...params) => db.prepare(sql).bind(...params);
  return {
    async readReservation(id) {
      if (!uuid.test(id ?? "")) throw new TypeError("Invalid visibility command ID");
      return await stmt(find, id).first();
    },

    async readDeletedGame(id) {
      if (!uuid.test(id ?? "")) throw new TypeError("Invalid deleted game ID");
      return await stmt("SELECT slug FROM visibility_deleted_games WHERE game_id = ?", id).first();
    },

    async reserve(command, actorId) {
      const { id, gameId, action, canonicalSlug, expectedRevision } = command;
      if (![id, gameId, actorId].every(value => typeof value === 'string' && uuid.test(value)) ||
          typeof canonicalSlug !== 'string' || !slug.test(canonicalSlug) ||
          !['withdraw', 'restore'].includes(action) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw new TypeError('Invalid visibility command');
      }
      const [, read] = await db.batch([
        stmt(`INSERT INTO visibility_command (command_id,game_id,actor_id,slug,action,expected_revision)
          VALUES (?,?,?,?,?,?) ON CONFLICT(command_id) DO NOTHING`, id, gameId, actorId, canonicalSlug, action, expectedRevision),
        stmt(find, id),
      ]);
      const row = read.results[0];
      if (!row || row.game_id !== gameId || row.actor_id !== actorId || row.slug !== canonicalSlug ||
          row.action !== action || row.expected_revision !== expectedRevision) {
        throw new Error('Visibility command conflicts with durable reservation');
      }
      return row;
    },

    async confirm(id, event) {
      const command = await stmt(find, id).first();
      if (!command || event.id !== id || event.gameId !== command.game_id || event.actorId !== command.actor_id ||
          event.action !== command.action || event.canonicalSlug !== command.slug || event.expectedRevision !== command.expected_revision ||
          !Number.isSafeInteger(event.revision) || event.revision <= command.expected_revision) {
        throw new Error('Registry event does not match the durable barrier');
      }
      const [, read] = await db.batch([
        stmt(`UPDATE visibility_command SET source_revision = ?
          WHERE command_id = ? AND source_revision IS NULL`, event.revision, id),
        stmt(find, id),
      ]);
      if (read.results[0]?.source_revision !== event.revision) throw new Error('Conflicting registry revision');
      return event.revision;
    },

    async pending(limit = 20, after = '') {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Invalid visibility recovery batch size');
      if (after !== '' && !uuid.test(after)) throw new RangeError('Invalid visibility recovery cursor');
      const rows = await stmt(`SELECT command_id FROM visibility_command
        WHERE source_revision IS NULL AND command_id > ? ORDER BY command_id LIMIT ?`, after, limit).all();
      return rows.results.map(row => row.command_id);
    },

    async publicationState() {
      const [state, denied] = await db.batch([
        stmt(`SELECT epoch, EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL) AS pending
          FROM visibility_epoch WHERE slot = 1`),
        stmt("SELECT game_id FROM visibility_denied_games ORDER BY game_id"),
      ]);
      if (!state.results[0]) throw new Error('Visibility epoch unavailable');
      return { ...state.results[0], denied: denied.results.map(row => row.game_id) };
    },

    async activate(generation, sha256, epoch, expectedActive) {
      if (!digest.test(generation) || !digest.test(sha256) || !Number.isSafeInteger(epoch) || epoch < 0) {
        throw new TypeError('Invalid visibility certificate');
      }
      if (expectedActive !== undefined && expectedActive !== null && !digest.test(expectedActive)) {
        throw new TypeError('Invalid previous generation');
      }
      const current = expectedActive === undefined ? [] : [expectedActive];
      const compare = current.length ? ' AND active_generation IS ?' : '';
      const [, activation] = await db.batch([
        stmt(`INSERT INTO visibility_certificate(generation,manifest_sha256,epoch)
          SELECT ?,?,? FROM visibility_epoch WHERE slot = 1 AND epoch = ?${compare}
          AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
          ON CONFLICT(generation) DO NOTHING`, generation, sha256, epoch, epoch, ...current),
        stmt(`UPDATE visibility_epoch SET active_generation = ? WHERE slot = 1 AND epoch = ?${compare}
          AND EXISTS (SELECT 1 FROM visibility_certificate WHERE generation = ? AND manifest_sha256 = ? AND epoch = ?)
          AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)`,
        generation, epoch, ...current, generation, sha256, epoch),
      ]);
      if (activation.meta.changes === 1) return;
      // A publisher may have lost the acknowledgement after the D1 batch
      // committed. Recover only the exact active certificate at this epoch.
      if (expectedActive !== undefined) {
        const active = await stmt(`SELECT 1 AS committed FROM visibility_epoch AS state
          JOIN visibility_certificate AS cert ON cert.generation = state.active_generation AND cert.epoch = state.epoch
          WHERE state.slot = 1 AND state.epoch = ? AND cert.generation = ? AND cert.manifest_sha256 = ?
          AND NOT EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL)`, epoch, generation, sha256).first();
        if (active?.committed === 1) return;
      }
      throw new Error('Visibility epoch changed or generation is not eligible');
    },
  };
}

export async function visibilityPermitsServing(db, generation, sha256) {
  if (!db || !digest.test(generation ?? '') || !digest.test(sha256 ?? '')) return false;
  try {
    const row = await db.prepare(`SELECT 1 AS permitted FROM visibility_epoch AS state
      JOIN visibility_certificate AS cert ON cert.generation = state.active_generation AND cert.epoch = state.epoch
      WHERE state.slot = 1 AND cert.generation = ? AND cert.manifest_sha256 = ?`).bind(generation, sha256).first();
    return row?.permitted === 1;
  } catch {
    return false;
  }
}
