import { softwareIdentity, validSoftwareCommand } from "./software-withdrawal.mjs";
import { acceptsProof } from "../edge/catalogue-proof.mjs";
import { UUID, boundedJson, privateHeaders } from "./private-library-worker.mjs";

const sha = /^[a-f0-9]{64}$/;

function reviewedSteamReservation(command, approval, now) {
  const games = command?.targets?.games;
  const from = Date.parse(approval?.from);
  const expires = Date.parse(approval?.expiresAt);
  return approval?.kind === 'reviewed-steam-score-reservation-v1' &&
    from <= now && expires > now && expires - from <= 24 * 3_600_000 &&
    UUID.test(approval.id ?? '') && command.id === approval.id &&
    sha.test(approval.payloadSha256 ?? '') && command.payloadSha256 === approval.payloadSha256 &&
    Array.isArray(games) && games.length > 0 && games.length <= 5 &&
    games.every(id => UUID.test(id)) && new Set(games).size === games.length &&
    JSON.stringify(games) === JSON.stringify(approval.games);
}

export function restrictSourceMutationControls(games, coordinator, store, steamApproval, clock = Date.now, softwareApproval) {
  async function withdrawalStrategy(frozen) {
    if (frozen) {
      if (!await store.hasScopedWithdrawalControls()) throw new Error('Scoped withdrawal source controls are inactive');
      return true;
    }
    if (!await store.hasActiveGameGuard()) throw new Error('Source reservation guard is inactive');
    return false;
  }

  function checkApproval(command, context, frozen) {
    const a = softwareApproval;
    const from = Date.parse(a?.from), until = Date.parse(a?.until), now = clock();
    const row = softwareIdentity(command.rows);
    if (!frozen || !a || a.kind !== 'reviewed-software-v1' ||
        !UUID.test(a.id ?? '') || command.id !== a.id || !UUID.test(a.actorId ?? '') ||
        context?.actorId !== a.actorId || a.gameId !== row.gameId || a.slug !== row.expectedSlug ||
        a.appId !== row.appId || !(from <= now && now < until && until - from <= 3600000)) {
      throw new Error('Missing exact software withdrawal approval');
    }
  }

  async function checkSource(command, context, step = () => {}) {
    step("identity");
    if (!await store.verifyScopedWithdrawalTargets(command.rows)) {
      throw new Error('Withdrawal target identities did not verify');
    }
    step("allowlist");
    if (command.action === 'withdraw-software' &&
        !await store.reviewedSoftwareReady(command.id, context.actorId, command.rows[0])) {
      throw new Error('Reviewed software target or source controls changed');
    }
  }

  return {
    games: {
      reconcileOtherPending: games.reconcileOtherPending,
      async mutate(command, context, existingOnly) {
        const frozen = await store.hasScopedPublicationUpdateFreeze();
        const software = command.action === 'withdraw-software';
        if (software) checkApproval(command, context, frozen);
        // A lost reply after PostgreSQL commit makes the target ineligible
        // for another write. Settle only an exact existing receipt first.
        if (software) {
          const committed = await games.reconcileSoftware(command, context);
          if (committed) return committed;
        }
        const withdrawal = software || (command.action === 'update' && command.rows.some(row => row?.isAdult === true));
        if (frozen && !withdrawal) throw new Error('The source freeze admits only scoped withdrawals');
        const scoped = withdrawal && await withdrawalStrategy(frozen);
        if (scoped) await checkSource(command, context);
        if (software) checkApproval(command, context, frozen);
        return games.mutate(command, context, existingOnly, scoped);
      },
    },
    automation: {
      reconcileOtherPending: coordinator.reconcileOtherPending,
      settleAutomation: coordinator.settleAutomation,
      async reserveAutomation(command, context) {
        if (await store.hasScopedPublicationUpdateFreeze()) {
          if (!reviewedSteamReservation(command, steamApproval, clock()) ||
              !await store.hasScopedSteamScoreControls()) throw new Error('The source freeze blocks automation reservations');
        }
        return coordinator.reserveAutomation(command, context);
      },
    },
    async verifyWithdrawalReadiness(command, step = () => {}) {
      step("freeze");
      const frozen = await store.hasScopedPublicationUpdateFreeze();
      step("approval");
      if (command) checkApproval(command, command, frozen);
      step("controls");
      await withdrawalStrategy(frozen);
      if (command) await checkSource(command, command, step);
      step("ledger");
      const result = await coordinator.verifyWithdrawalReadiness();
      if (!command) return result;
      checkApproval(command, command, frozen);
      return { ...result, softwareCommandId: command.id };
    },
  };
}

/** Invoked by the incumbent server after authentication, never by a browser. */
export function createSourceMutationWorker({ games, verifyAdmin, automation, verifyAutomation, verifyWithdrawalReadiness }) {
  const reply = (status, data) => Response.json(data, { status, headers: {
    ...privateHeaders, ...(status === 503 && { "Retry-After": "30" }),
  } });
  return { async fetch(request, env) {
    const url = new URL(request.url);
    const automated = url.pathname === "/internal/source/maintenance-mutation";
    const readiness = url.pathname === "/internal/source/withdrawal-readiness";
    const proof = automated ? env.SOURCE_MUTATION_MAINTENANCE_PROOF : env.SOURCE_MUTATION_PROOF;
    if (url.origin !== env.SOURCE_MUTATION_ORIGIN ||
        (!automated && !readiness && url.pathname !== "/internal/source/game-mutation") ||
        url.search || request.method !== "POST" || request.headers.has("Origin") || request.headers.has("Cookie") ||
        !acceptsProof(request, proof)) return reply(404, { success: false });
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
      return reply(415, { success: false });
    }
    let body;
    try { body = await boundedJson(request, readiness ? 1024 : automated ? 8_192 : 65_536); }
    catch (error) { return reply(error instanceof RangeError ? 413 : 400, { success: false }); }
    if (readiness) {
      const software = validSoftwareCommand(body);
      if (!software && (!body || !UUID.test(body.actorId ?? '') || Object.keys(body).some(key => key !== 'actorId'))) return reply(400, { success: false });
      let phase = "administrator";
      try {
        const actorId = body.actorId.toLowerCase();
        if (await verifyAdmin(actorId) !== actorId) return reply(403, { success: false });
        return reply(200, { success: true, ...await verifyWithdrawalReadiness(software ? body : undefined, value => {
          if (["freeze","approval","controls","identity","allowlist","ledger"].includes(value)) phase = value;
        }) });
      } catch (err) {
        // Only the proof-authenticated, non-mutating operator probe gets a
        // bounded category. Never serialize SQL text, provider errors or IDs.
        const code = ["28P01","28000","42501","53300","57014","CONNECT_TIMEOUT","CONNECTION_CLOSED",
          "CONNECTION_ENDED","ECONNRESET","ETIMEDOUT","ECONNREFUSED"].includes(err?.code) ? err.code : "unavailable";
        return reply(503, { success: false, phase, code });
      }
    }
    if (automated) {
      const actorId = env.SOURCE_MUTATION_MAINTENANCE_ACTOR;
      if (!automation || !verifyAutomation || !UUID.test(actorId ?? "") || body?.actorId !== actorId ||
          !UUID.test(body?.id ?? "") || !["reserve", "settle"].includes(body?.action) ||
          Object.keys(body.targets ?? {}).length !== 1 || !Array.isArray(body.targets?.games)) {
        return reply(400, { success: false });
      }
      const command = { id: body.id, payloadSha256: body.payloadSha256, targets: body.targets };
      try {
        if (body.action === "reserve") {
          if (await verifyAutomation(actorId) !== actorId) return reply(403, { success: false });
          await automation.reconcileOtherPending(command.id, actorId);
          const intent = await automation.reserveAutomation(command, { actorId, automation: true });
          return reply(200, { success: true, intent });
        }
        const receipt = await automation.settleAutomation(command, { actorId, automation: true });
        if (!receipt || receipt.actorId !== actorId || receipt.automated !== true) return reply(409, { success: false });
        return reply(200, { success: true, commandId: receipt.id, outcome: receipt.outcome, result: receipt.result });
      } catch {
        return reply(503, { success: false });
      }
    }
    if (body?.action === 'withdraw-software' && !validSoftwareCommand(body)) return reply(400, { success: false });
    if (!UUID.test(body?.id ?? "") || !UUID.test(body?.actorId ?? "") ||
        !["delete", "update", "patch", "withdraw-store", "withdraw-software"].includes(body?.action) ||
        (body.existingOnly !== undefined && (body.action !== "patch" || typeof body.existingOnly !== "boolean")) ||
        !Array.isArray(body?.rows) || body.rows.length < 1 || body.rows.length > 100) return reply(400, { success: false });
    try {
      const actorId = await verifyAdmin(body.actorId.toLowerCase());
      if (actorId !== body.actorId.toLowerCase()) return reply(403, { success: false });
      // A reviewed software command may only settle its own exact receipt.
      if (!body.existingOnly && body.action !== 'withdraw-software') await games.reconcileOtherPending(body.id.toLowerCase());
      const receipt = await games.mutate({ id: body.id.toLowerCase(), action: body.action, rows: body.rows },
        { actorId }, body.existingOnly === true);
      if (!receipt) return reply(404, { success: false });
      if (receipt?.id !== body.id.toLowerCase() || receipt.outcome !== "committed") return reply(409, { success: false });
      return reply(200, { success: true, commandId: receipt.id, publicationPending: true, affected: receipt.result });
    } catch {
      return reply(503, { success: false });
    }
  } };
}
