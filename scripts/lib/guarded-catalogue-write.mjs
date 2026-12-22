import { createHash, randomUUID } from "node:crypto";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function assertCatalogueMaintenanceTriggers(triggers, required) {
  const guarded = process.env.CATALOGUE_SOURCE_MUTATION_GUARD === "1";
  const optional = ["claim_game_provider_ids", "refresh_explore_inputs", "catalogue_capture_change", "catalogue_capture_game_update", "dirty_projected_games_update",
    "dirty_projected_games_membership", "dirty_truncate_games"];
  const guard = ["preserve_game_slug_ownership", "guarded_game_delete", "guarded_game_update", "guarded_game_truncate"];
  const expected = new Set([...required, ...optional, ...(guarded ? guard : [])]);
  const active = triggers.filter(row => guarded || row.tgenabled !== "D" ||
    (!optional.includes(row.tgname) && !guard.includes(row.tgname)));
  if (!active.every(row => expected.has(row.tgname) && ["O", "A"].includes(row.tgenabled)) ||
      ![...required, ...(guarded ? guard : [])].every(name => active.some(row => row.tgname === name))) {
    throw Error("Review unexpected or missing catalogue triggers before maintenance");
  }
}

function commandFor(operation, actorId, ids, inputs, invocation = "") {
  const games = [...ids].sort();
  if (!games.length || games.length > 100 || games.some(id => !uuid.test(id)) ||
      new Set(games).size !== games.length) throw Error("Invalid guarded catalogue write scope");
  const payloadSha256 = hash([operation, games, inputs]);
  const hex = hash(["catalogue-maintenance", actorId, payloadSha256, invocation]);
  const id = [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16),
    "8" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
  return { id, actorId, targets: { games }, payloadSha256 };
}

export function reviewedSteamReservation(actorId, ids, planSha256, approvalSha256, from, expiresAt) {
  if (!uuid.test(actorId ?? "") || !/^[a-f0-9]{64}$/.test(planSha256 ?? "") ||
      !/^[a-f0-9]{64}$/.test(approvalSha256 ?? "") || !Array.isArray(ids) || ids.length > 5 ||
      !(Date.parse(from) < Date.parse(expiresAt))) {
    throw Error("Invalid reviewed Steam reservation approval");
  }
  const { id, payloadSha256, targets } = commandFor('steam-score-correction', actorId, ids, { planSha256 }, approvalSha256);
  return { kind: 'reviewed-steam-score-reservation-v1', id, payloadSha256, games: targets.games, from, expiresAt };
}

async function send(url, proof, command, action, fetchRequest) {
  const response = await fetchRequest(url, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
    headers: { Authorization: "Bearer " + proof, "Content-Type": "application/json" },
    body: JSON.stringify({ ...command, action }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Catalogue maintenance " + action + " unavailable (" + response.status + ")");
  }
  const body = await response.json();
  if (body?.success !== true) throw Error("Invalid catalogue maintenance response");
  return body;
}

/**
 * The write callback performs only PostgreSQL work. Register the exact
 * bounded targets and relevant inputs before the guarded SQL statement.
 */
export async function runCatalogueWrite(sql, operation, write, { transaction = true } = {}) {
  const direct = register => transaction ? sql.begin(tx => write(tx, register)) : write(sql, register);
  if (process.env.CATALOGUE_SOURCE_MUTATION_GUARD !== "1") {
    return direct(() => {});
  }
  let scope;
  try {
    return await direct((ids, inputs) => { scope = { ids, inputs }; });
  } catch (error) {
    // A Vercel rotation cannot use the detached bridge to reserve a
    // withdrawal. Preserve the PostgreSQL rollback and defer the entire row.
    if (process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION ||
        error?.code !== "VG001" || !scope) throw error;
  }

  return withCatalogueReservation(operation, scope.ids, scope.inputs, async (intent, outcome) => {
    await sql.begin(async tx => {
      await tx`SET LOCAL statement_timeout = '1500ms'`;
      await tx`SET LOCAL lock_timeout = '250ms'`;
      const [{ claimed }] = await tx`SELECT catalogue_mutation.claim_automation(${intent.id},${intent.actor},${intent.digest},
        ${tx.json(intent.targets)},${outcome}) AS claimed`;
      if (!claimed || outcome === "cancelled") return;
      let revalidated = false;
      const result = await write(tx, (ids, inputs) => {
        if (commandFor(operation, intent.actor, ids, inputs).payloadSha256 !==
            commandFor(operation, intent.actor, scope.ids, scope.inputs).payloadSha256) {
          throw Error("Catalogue maintenance inputs changed after reservation");
        }
        revalidated = true;
      });
      if (!revalidated) throw Error("Catalogue maintenance scope disappeared after reservation");
      const [{ saved }] = await tx`SELECT catalogue_mutation.record_result(${intent.id},${tx.json(result ?? null)}) AS saved`;
      if (!saved) throw Error("Could not save catalogue maintenance result");
    });
  });
}

export async function withCatalogueReservation(operation, ids, inputs, apply, { invocation = randomUUID(), onCommand, fetchRequest = fetch } = {}) {
  const { CATALOGUE_SOURCE_MUTATION_ORIGIN: endpoint, CATALOGUE_SOURCE_MUTATION_MAINTENANCE_PROOF: proof,
    CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR: actorId } = process.env;
  const origin = new URL(endpoint ?? "");
  if (origin.protocol !== "https:" || origin.origin !== endpoint || !/^[a-f0-9]{64}$/.test(proof ?? "") ||
      !uuid.test(actorId ?? "")) throw Error("Catalogue maintenance bridge is unconfigured");
  const url = new URL("/internal/source/maintenance-mutation", origin);
  // A cancelled run must not suppress the same planned work in a later
  // scheduled run. Recovery within this request keeps this exact command.
  const command = commandFor(operation, actorId, ids, inputs, invocation);
  onCommand?.(command.id);
  const expectedDigest = hash({ actor: actorId, payload: command.payloadSha256, targets: command.targets });
  const { intent } = await send(url, proof, command, "reserve", fetchRequest);
  if (intent?.id !== command.id || intent.actor !== actorId || intent.digest !== expectedDigest) {
    throw Error("Catalogue maintenance reservation does not match the requested intent");
  }

  const bound = { id: command.id, actor: actorId, digest: expectedDigest, targets: command.targets };
  let writeFailure;
  try {
    await apply(bound, "committed");
  } catch (error) {
    writeFailure = error;
    // A previously committed transaction wins against cancellation for the
    // same command, including if the source response was interrupted.
    await apply(bound, "cancelled");
  }
  const receipt = await send(url, proof, command, "settle", fetchRequest);
  if (receipt.commandId !== command.id || receipt.outcome !== "committed") {
    throw writeFailure ?? Error("Catalogue maintenance command did not commit");
  }
  return receipt.result;
}
