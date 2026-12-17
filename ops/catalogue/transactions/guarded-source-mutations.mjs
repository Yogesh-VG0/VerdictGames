import { migrationDigest } from "../publication/reconcile-current-data.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tables = new Set(["games", "editorial_reviews", "lists", "list_items", "mobile_store_listings", "profiles", "reviews"]);
const gamePatchFields = new Set([
  "title", "subtitle", "description", "score", "verdict_label", "verdict_summary",
  "pros", "cons", "monetization", "performance_notes", "monetization_notes", "featured", "trending",
  "genres", "tags", "platforms", "cover_image", "header_image", "steam_url", "trailer_url",
  "screenshots", "trailer_thumbnail", "developer", "publisher", "release_date", "franchise", "website_url",
  "wikipedia_url", "metacritic_url", "reddit_url", "igdb_url", "play_store_url", "is_provisional", "release_status",
  "igdb_rating", "media_source", "rawg_metacritic", "is_free",
]);
class GameRevisionChanged extends Error {}

function validate(command, actor) {
  if (!command || !uuid.test(command.id ?? "") || !uuid.test(actor ?? "") ||
      !/^[a-f0-9]{64}$/.test(command.payloadSha256 ?? "") ||
      !command.targets || typeof command.targets !== "object") throw new TypeError("Invalid source mutation intent");
  const targets = Object.fromEntries(Object.entries(command.targets).map(([table, ids]) => {
    if (!tables.has(table) || !Array.isArray(ids) || !ids.length || ids.length > 100 ||
        !ids.every(id => typeof id === "string" && uuid.test(id)) || new Set(ids).size !== ids.length) {
      throw new TypeError("Invalid source mutation scope");
    }
    return [table, [...ids].sort()];
  }));
  const count = Object.values(targets).reduce((total, ids) => total + ids.length, 0);
  if (count < 1 || count > 100) throw new RangeError("Source mutation scope exceeds its bound");
  return { id: command.id, actor, targets, digest: migrationDigest({ actor, payload: command.payloadSha256, targets }) };
}

/** The caller owns authorization and supplies a trusted, bounded source writer. */
export function createGuardedSourceMutations({ db, source, authorize }) {
  const statement = (sql, ...params) => db.prepare(sql).bind(...params);
  const read = id => statement("SELECT * FROM source_mutation_barrier WHERE command_id=?", id).first();
  async function complete(reservation, receipt) {
    if (receipt?.id !== reservation.command_id || receipt.digest !== reservation.intent_sha256 ||
        !["committed", "cancelled"].includes(receipt.outcome) ||
        !/^[1-9]\d{0,19}$/.test(receipt.sourceXid ?? "")) throw new Error("No matching committed source receipt");
    const { deletedGames, targets } = receipt;
    if (!Array.isArray(deletedGames) || deletedGames.length > 100 ||
        (receipt.outcome === "cancelled" && deletedGames.length) ||
        deletedGames.some(game => !uuid.test(game?.id ?? "") || !/^[a-z0-9-]{1,100}$/.test(game?.slug ?? "") ||
          !targets?.games?.includes(game.id)) ||
        new Set(deletedGames.map(game => game.id)).size !== deletedGames.length) {
      throw new Error("Invalid source deletion receipt");
    }
    const hash = migrationDigest(receipt);
    const hidden = Array.isArray(receipt.result) ? receipt.result.filter(game => game?.catalogueHidden === true) : [];
    if (hidden.length && (receipt.outcome !== 'committed' || receipt.automated || hidden.length > 100 ||
        hidden.some(game => !uuid.test(game.id ?? '') || !targets?.games?.includes(game.id)) ||
        new Set(hidden.map(game => game.id)).size !== hidden.length)) throw new Error('Invalid source withdrawal receipt');
    // Existing receipts use the original settlement shape and remain replayable.
    const visibility = hidden.length ? statement(`UPDATE source_mutation_barrier
        SET outcome=?,source_xid=?,receipt_sha256=?,deleted_games_json=?,hidden_games_json=?
        WHERE command_id=? AND outcome IS NULL`, receipt.outcome, receipt.sourceXid, hash,
      JSON.stringify(deletedGames), JSON.stringify(hidden.map(game => game.id)), receipt.id) :
      statement(`UPDATE source_mutation_barrier SET outcome=?,source_xid=?,receipt_sha256=?,deleted_games_json=?
        WHERE command_id=? AND outcome IS NULL`, receipt.outcome, receipt.sourceXid, hash, JSON.stringify(deletedGames), receipt.id);
    const [, settled] = await db.batch([
      visibility,
      statement("SELECT * FROM source_mutation_barrier WHERE command_id=?", receipt.id),
    ]);
    if (settled.results[0]?.receipt_sha256 !== hash) throw new Error("Source mutation settlement conflicts");
    return receipt;
  }
  async function verifyWithdrawalLedger() {
    const row = await statement(`SELECT count(*) AS ready FROM sqlite_schema WHERE
      (type='trigger' AND name='source_mutation_record_hidden') OR
      (type='table' AND name='source_hidden_game')`).first();
    if (row?.ready !== 2) throw new Error('Source withdrawal ledger is unavailable');
  }
  async function reserve(intent, existingOnly, automated = false) {
    const reservation = existingOnly ? await read(intent.id) : (await db.batch([
      statement(`INSERT INTO source_mutation_barrier(command_id,intent_sha256,automation_intent)
        VALUES(?,?,?) ON CONFLICT(command_id) DO NOTHING`, intent.id, intent.digest, automated ? JSON.stringify(intent) : null),
      statement("SELECT * FROM source_mutation_barrier WHERE command_id=?", intent.id),
    ]))[1].results[0];
    if (!reservation && existingOnly) return null;
    if (reservation?.intent_sha256 !== intent.digest) throw new Error("Source mutation reservation conflicts");
    return reservation;
  }
  async function dispatch(command, context, outcome, write, existingOnly) {
    const intent = validate(command, await authorize(context, command, outcome));
    const reservation = await reserve(intent, existingOnly);
    if (!reservation) return null;
    const receipt = reservation.outcome ? await source.find(intent.id) : await source.claim(intent, outcome, write);
    return complete(reservation, receipt);
  }
  async function recover(reservation) {
    if (!reservation) return null;
    const receipt = await source.find(reservation.command_id);
    return receipt ? complete(reservation, receipt) : null;
  }
  return {
    verifyWithdrawalLedger,
    async reconcileExact(command, context) {
      const intent = validate(command, await authorize(context, command, "committed"));
      return recover(await reserve(intent, true));
    },
    async verifyWithdrawalReadiness() {
      await verifyWithdrawalLedger();
      const state = await statement(`SELECT state.epoch, cert.generation,
        EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL) AS sourcePending,
        EXISTS (SELECT 1 FROM visibility_command WHERE source_revision IS NULL) AS visibilityPending
        FROM visibility_epoch AS state
        JOIN visibility_certificate AS cert ON cert.generation=state.active_generation AND cert.epoch=state.epoch
        WHERE state.slot=1`).first();
      if (!state || state.sourcePending || state.visibilityPending) throw new Error('No settled active visibility certificate');
      return { epoch: state.epoch, generation: state.generation };
    },
    mutate: (command, context, write, existingOnly = false) => dispatch(command, context, "committed", write, existingOnly),
    cancel: (command, context) => dispatch(command, context, "cancelled"),
    async reserveAutomation(command, context) {
      const intent = validate(command, await authorize(context, command, "automation"));
      await reserve(intent, false, true);
      return intent;
    },
    async settleAutomation(command, context) {
      const intent = validate(command, await authorize(context, command, "automation"));
      return recover(await reserve(intent, true));
    },
    async reconcile(id) {
      if (!uuid.test(id ?? "")) throw new TypeError("Invalid source mutation command");
      return recover(await read(id));
    },
    async reconcileOtherPending(id, automationActor) {
      if (!uuid.test(id ?? "")) throw new TypeError("Invalid source mutation command");
      const pending = await statement(`SELECT *,unixepoch()-reserved_at AS age_seconds FROM source_mutation_barrier
        WHERE outcome IS NULL AND command_id <> ? LIMIT 1`, id).first();
      const result = await recover(pending);
      if (result || !pending?.automation_intent || pending.age_seconds < 300 || !automationActor) return result;
      const intent = JSON.parse(pending.automation_intent);
      if (intent.actor !== automationActor || intent.id !== pending.command_id || intent.digest !== pending.intent_sha256) {
        return null;
      }
      // Source cancellation competes for the original durable claim. A
      // committed mutation always wins and must be settled as committed.
      return complete(pending, await source.cancelAutomation(intent));
    },
  };
}

export async function verifySourceMutationPrefix(primary, before, epoch) {
  if (!/^[1-9]\d{0,19}$/.test(before ?? "") || !Number.isSafeInteger(epoch)) return false;
  const row = await primary.prepare(`SELECT epoch,
      EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL) AS pending,
      (SELECT source_xid FROM source_mutation_barrier WHERE outcome = 'committed'
        ORDER BY length(source_xid) DESC, source_xid DESC LIMIT 1) AS latest
    FROM visibility_epoch WHERE slot=1`).bind().first();
  return row?.epoch === epoch && row.pending === 0 &&
    (row.latest === null || BigInt(row.latest) < BigInt(before));
}

function gameMutationIntent({ id, rows, action }) {
  if (action === "withdraw-software") {
    const row = Array.isArray(rows) && rows.length === 1 && rows[0];
    if (!row || Object.keys(row).sort().join() !== "appId,expectedSlug,gameId" ||
        typeof row.gameId !== "string" || !uuid.test(row.gameId) ||
        typeof row.expectedSlug !== "string" || !/^[a-z0-9-]{1,100}$/.test(row.expectedSlug) ||
        !Number.isSafeInteger(row.appId) || row.appId < 1 || row.appId > 4294967295) {
      throw new TypeError("Invalid reviewed software identity");
    }
    const changes = [{ gameId: row.gameId, expectedSlug: row.expectedSlug, appId: row.appId }];
    return { changes, command: { id, targets: { games: [row.gameId] }, payloadSha256: migrationDigest({ action, changes }) } };
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 100 ||
      !["delete", "update", "patch", "withdraw-store"].includes(action) ||
      (action === "patch" && rows.length !== 1)) throw new TypeError("Invalid game mutation batch");
  if (action === "withdraw-store") {
    const changes = rows.map(({ gameId, expectedSlug, store, externalId }) => {
      if (!uuid.test(gameId ?? "") || !/^[a-z0-9-]{1,100}$/.test(expectedSlug ?? "") ||
          !["google_play", "app_store"].includes(store) || !/^[a-zA-Z0-9._-]{1,200}$/.test(externalId ?? "")) {
        throw new TypeError("Invalid store withdrawal identity");
      }
      return { gameId, expectedSlug, store, externalId };
    }).sort((left, right) => left.gameId.localeCompare(right.gameId));
    return { changes, command: { id, targets: { games: changes.map(row => row.gameId) },
      payloadSha256: migrationDigest({ action, changes }) } };
  }
  if (action === "patch") {
    const [{ gameId, expectedSlug, expectedUpdatedAt, patch, reason = null }] = rows;
    if (!uuid.test(gameId ?? "") || !/^[a-z0-9-]{1,100}$/.test(expectedSlug ?? "") ||
        typeof expectedUpdatedAt !== "string" || expectedUpdatedAt.length > 40 ||
        !Number.isFinite(Date.parse(expectedUpdatedAt)) || !patch || Array.isArray(patch) ||
        (reason !== null && (typeof reason !== "string" || reason.length > 1000)) ||
        typeof patch !== "object" || Object.keys(patch).length === 0 ||
        Object.keys(patch).some(field => !gamePatchFields.has(field))) {
      throw new TypeError("Invalid game patch intent");
    }
    const changes = [{ gameId, expectedSlug, expectedUpdatedAt, patch, reason }];
    return { changes, command: { id, targets: { games: [gameId] }, payloadSha256: migrationDigest({ action, changes }) } };
  }
  const changes = rows.map(({ gameId, expectedSlug, slug, isAdult }) => {
    if (!uuid.test(gameId ?? "") || !/^[a-z0-9-]{1,100}$/.test(expectedSlug ?? "") ||
        (slug !== undefined && !/^[a-z0-9-]{1,100}$/.test(slug)) ||
        (isAdult !== undefined && typeof isAdult !== "boolean") ||
        (action === "update" && slug === undefined && isAdult === undefined)) {
      throw new TypeError("Invalid game mutation row");
    }
    return action === "delete" ? { gameId, expectedSlug } : { gameId, expectedSlug, slug, isAdult };
  }).sort((left, right) => left.gameId.localeCompare(right.gameId));
  const command = { id, targets: { games: changes.map(row => row.gameId) },
    payloadSha256: migrationDigest({ action, changes }) };
  return { command, changes };
}

/** Adapter for the incumbent's game delete and visibility update operations. */
export function createGameMutationAdapter(coordinator) {
  return {
    reconcileOtherPending: id => coordinator.reconcileOtherPending(id),
    reconcileSoftware(mutation, context) {
      if (mutation.action !== 'withdraw-software') throw new TypeError('Software withdrawal required');
      return coordinator.reconcileExact(gameMutationIntent(mutation).command, context);
    },
    cancel: (mutation, context) => coordinator.cancel(gameMutationIntent(mutation).command, context),
    async mutate(mutation, context, existingOnly = false, scopedWithdrawal = false) {
      const { command, changes } = gameMutationIntent(mutation);
      const action = mutation.action;
      const software = action === 'withdraw-software';
      if (software && !scopedWithdrawal) throw new Error('Software exclusion requires the protected freeze');
      if (!software && scopedWithdrawal && (action !== 'update' || changes.some(row => row.isAdult !== true || row.slug !== undefined))) {
        throw new TypeError('Scoped withdrawal only accepts exact non-delete visibility changes');
      }
      if (software || (action === 'update' && changes.some(row => row.isAdult === true))) await coordinator.verifyWithdrawalLedger();
      const write = async tx => {
        const affected = [];
        for (const row of changes) {
          const { gameId, expectedSlug, slug, isAdult } = row;
          let result;
          if (software) {
            const hidden = await tx`SELECT * FROM catalogue_mutation.withdraw_reviewed_software(
              ${command.id},${gameId},${expectedSlug},${row.appId}::bigint)`;
            if (hidden.length !== 1 || hidden[0].id !== gameId || hidden[0].slug !== expectedSlug) {
              throw new Error("Software exclusion scope changed");
            }
            affected.push({ id: gameId, slug: expectedSlug, title: hidden[0].title, catalogueHidden: true });
            continue;
          }
          if (action === "delete") {
            result = await tx`DELETE FROM public.games WHERE id=${gameId} AND slug=${expectedSlug} RETURNING id,slug,title`;
          } else if (action === "withdraw-store") {
            result = await tx`SELECT * FROM catalogue_mutation.withdraw_store(${gameId},${expectedSlug},${row.store},${row.externalId})`;
            if (!result.length) throw new GameRevisionChanged("Verified store listing was missing or changed");
          } else if (action === "patch") {
            result = await tx`SELECT * FROM catalogue_mutation.patch_game(${gameId},${expectedSlug},
                ${row.expectedUpdatedAt}::timestamptz,${tx.json(row.patch)}::jsonb,${row.reason})`;
            if (!result.length) throw new GameRevisionChanged("Game was missing or changed before source commit");
          } else if (scopedWithdrawal) {
            try {
              result = await tx`SELECT * FROM catalogue_mutation.apply_scoped_withdrawal(${command.id},${gameId},${expectedSlug})`;
            } catch (error) {
              if (error?.code === 'VG002') throw new GameRevisionChanged('Game identity changed after withdrawal preflight');
              throw error;
            }
          } else {
            result = await tx`UPDATE public.games SET slug=coalesce(${slug ?? null},slug),is_adult=coalesce(${isAdult ?? null},is_adult)
                WHERE id=${gameId} AND slug=${expectedSlug} RETURNING id,slug,title,is_adult`;
          }
          if (result.length !== 1) throw Error("Game was missing or changed before source commit");
          if (action === 'update' && isAdult === true && result[0].is_adult !== true) throw Error('Source withdrawal was not stored');
          if (action === 'update') {
            const { id, slug, title } = result[0];
            affected.push({ id, slug, title, ...(isAdult === true && { catalogueHidden: true }) });
            continue;
          }
          affected.push(result[0]);
        }
        return affected;
      };
      try {
        return await coordinator.mutate(command, context, write, existingOnly);
      } catch (error) {
        if (!(error instanceof GameRevisionChanged)) throw error;
        // The source transaction rolled back. A competing commit and cancellation
        // still resolve through the exact same durable command claim.
        return coordinator.cancel(command, context);
      }
    },
  };
}

export function createPostgresSourceMutationStore(sql) {
  async function find(id) {
    const [row] = await sql`SELECT command_id AS id,actor_id AS "actorId",intent_sha256 AS digest,
      source_xid::text AS "sourceXid",outcome,result,targets,automated,deleted_games AS "deletedGames"
      FROM catalogue_mutation.receipts WHERE command_id = ${id}`;
    return row ?? null;
  }
  return {
    find,
    async hasActiveGameGuard() {
      const [row] = await sql`SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger AS t
        JOIN pg_catalog.pg_proc AS p ON p.oid=t.tgfoid
        JOIN pg_catalog.pg_namespace AS n ON n.oid=p.pronamespace
        WHERE t.tgrelid='public.games'::regclass AND t.tgname='guarded_game_update'
          AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal
          AND n.nspname='catalogue_mutation' AND p.proname='require_reservation'
      ) AS active`;
      return row?.active === true;
    },
    async hasScopedPublicationUpdateFreeze() {
      const [row] = await sql`SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger AS t
        WHERE t.tgrelid='public.games'::regclass AND t.tgname='scoped_publication_games_update'
          AND t.tgenabled IN ('O','A') AND NOT t.tgisinternal
      ) AS active`;
      return row?.active !== false;
    },
    async hasScopedWithdrawalControls() {
      const [row] = await sql`SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_roles owner ON owner.oid=p.proowner
        JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace
        WHERE p.oid=pg_catalog.to_regprocedure('catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text)')
          AND ns.nspname='catalogue_mutation' AND p.prosecdef
          AND owner.rolname='catalogue_withdrawal_executor' AND NOT owner.rolcanlogin AND NOT owner.rolbypassrls
          AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
          AND pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure('catalogue_mutation.verify_scoped_withdrawal_targets(jsonb)'),'EXECUTE')
          AND pg_catalog.to_regclass('catalogue_mutation.scoped_withdrawal') IS NOT NULL
          AND (SELECT count(*) FROM pg_catalog.pg_trigger
            WHERE tgname LIKE 'scoped_publication_%' AND tgenabled='A')=5
      ) AS active`;
      return row?.active === true;
    },
    async reviewedSoftwareReady(commandId, actorId, { gameId, expectedSlug, appId }) {
      const [row] = await sql`SELECT catalogue_mutation.reviewed_software_ready(
        ${commandId},${actorId},${gameId},${expectedSlug},${appId}::bigint) AS ready`;
      return row?.ready === true;
    },
    async verifyScopedWithdrawalTargets(rows) {
      const targets = rows.map(({ gameId: id, expectedSlug: slug }) => ({ id, slug }));
      const [row] = await sql`SELECT catalogue_mutation.verify_scoped_withdrawal_targets(${sql.json(targets)}::jsonb) AS matches`;
      return row?.matches === true;
    },
    async hasScopedSteamScoreControls() {
      const [row] = await sql`SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_roles executor ON executor.oid=p.proowner
        JOIN pg_catalog.pg_roles operator ON operator.rolname='catalogue_steam_score_operator'
        WHERE p.oid=pg_catalog.to_regprocedure('catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)')
          AND p.prosecdef AND executor.rolname='catalogue_steam_score_executor'
          AND NOT executor.rolcanlogin AND NOT executor.rolbypassrls
          AND NOT operator.rolsuper AND NOT operator.rolbypassrls AND NOT operator.rolcreaterole
          AND pg_catalog.has_function_privilege(operator.oid,p.oid,'EXECUTE')
          AND NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
          AND pg_catalog.to_regclass('catalogue_score_maintenance.queue') IS NOT NULL
          AND (SELECT count(*) FROM pg_catalog.pg_trigger
            WHERE tgname LIKE 'scoped_publication_%' AND tgenabled='A'
              AND tgfoid=pg_catalog.to_regprocedure('catalogue_mutation.reject_scoped_publication_mutation()'))=5
      ) AS active`;
      return row?.active === true;
    },
    async readAliasOwners(names) {
      if (!Array.isArray(names) || !names.length || names.length > 100 ||
          names.some(name => typeof name !== "string" || !/^[a-z0-9-]{1,100}$/.test(name)) ||
          new Set(names).size !== names.length) throw new TypeError("Invalid alias ownership query");
      const rows = await sql`SELECT slug,game_id AS id FROM catalogue_mutation.slug_owner
        WHERE slug = ANY(ARRAY(SELECT jsonb_array_elements_text(${sql.json(names)}::jsonb)))`;
      const byName = new Map(rows.map(({ slug, id }) => [slug, id]));
      return names.filter(name => byName.has(name)).map(name => [name, byName.get(name)]);
    },
    async verifyAdmin(actorId) {
      const [row] = await sql`SELECT catalogue_mutation.verify_admin(${actorId}) AS id`;
      return row?.id ?? null;
    },
    async verifyAutomation(actorId) {
      const [row] = await sql`SELECT catalogue_mutation.verify_automation(${actorId}) AS id`;
      return row?.id ?? null;
    },
    async cancelAutomation(intent) {
      await sql.begin(async tx => {
        await tx`SET LOCAL statement_timeout = '1500ms'`;
        await tx`SET LOCAL lock_timeout = '250ms'`;
        await tx`SELECT catalogue_mutation.cancel_automation(${intent.id},${intent.actor},
          ${intent.digest},${tx.json(intent.targets)})`;
      });
      return find(intent.id);
    },
    async claim(intent, outcome, write) {
      if (outcome === "committed" && typeof write !== "function") throw new TypeError("Source mutation writer unavailable");
      await sql.begin(async tx => {
        await tx`SET LOCAL statement_timeout = '1500ms'`;
        await tx`SET LOCAL lock_timeout = '250ms'`;
        const [{ claimed }] = await tx`SELECT catalogue_mutation.claim(${intent.id},${intent.actor},${intent.digest},
          ${tx.json(intent.targets)},${outcome}) AS claimed`;
        if (claimed && outcome === "committed") {
          const result = await write(tx, intent.targets);
          const [{ saved }] = await tx`SELECT catalogue_mutation.record_result(${intent.id},${tx.json(result ?? [])}) AS saved`;
          if (!saved) throw Error("Could not save source mutation result");
        }
      });
      return find(intent.id);
    },
  };
}
