import postgres from "postgres";
import { acceptsProof } from "../edge/catalogue-proof.mjs";
import { privateHeaders } from "./private-library-worker.mjs";
import { createGameMutationAdapter, createGuardedSourceMutations, createPostgresSourceMutationStore } from "./guarded-source-mutations.mjs";
import { createSourceMutationWorker, restrictSourceMutationControls } from "./source-mutation-worker.mjs";

const rejected = status => Response.json({ success: false }, { status, headers: privateHeaders });

const sourceMutationWorker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const admin = ["/internal/source/game-mutation", "/internal/source/withdrawal-readiness"].includes(url.pathname);
    const maintenance = url.pathname === "/internal/source/maintenance-mutation";
    if (env.SOURCE_MUTATION_ENABLED !== "1" || url.origin !== env.SOURCE_MUTATION_ORIGIN ||
        (!admin && !maintenance) || request.method !== "POST" || url.search ||
        !acceptsProof(request, admin ? env.SOURCE_MUTATION_PROOF : env.SOURCE_MUTATION_MAINTENANCE_PROOF)) {
      return rejected(404);
    }
    let address;
    try { address = new URL(env.SOURCE_MUTATION_DB_URL); }
    catch { return rejected(503); }
    if (!["postgres:", "postgresql:"].includes(address.protocol) || address.hostname !== env.SOURCE_MUTATION_DB_HOST ||
        address.search || address.hash || !/^catalogue_mutation_worker(?:\.[a-z0-9]{20})?$/.test(address.username) ||
        !address.password || !env.VISIBILITY) return rejected(503);

    const sql = postgres(address.href, {
      max: 1, prepare: false, fetch_types: false, idle_timeout: 1, connect_timeout: 2,
      ssl: { rejectUnauthorized: true }, connection: { application_name: "catalogue-mutation-bridge" },
    });
    try {
      const store = createPostgresSourceMutationStore(sql);
      let steamApproval, softwareApproval;
      if (admin && env.SOURCE_MUTATION_REVIEWED_SOFTWARE?.length <= 1024) {
        try { softwareApproval = JSON.parse(env.SOURCE_MUTATION_REVIEWED_SOFTWARE); }
        catch { return rejected(503); }
      }
      if (maintenance && env.SOURCE_MUTATION_REVIEWED_STEAM?.length <= 1024) {
        try { steamApproval = JSON.parse(env.SOURCE_MUTATION_REVIEWED_STEAM); }
        catch { return rejected(503); }
      }
      const coordinator = createGuardedSourceMutations({ db: env.VISIBILITY, source: store,
        authorize: (context, _command, outcome) => outcome === "automation"
          ? context.automation && context.actorId === env.SOURCE_MUTATION_MAINTENANCE_ACTOR ? context.actorId : null
          : context.actorId,
      });
      const games = createGameMutationAdapter(coordinator);
      return await createSourceMutationWorker({
        ...restrictSourceMutationControls(games, coordinator, store, steamApproval, Date.now, softwareApproval),
        verifyAdmin: store.verifyAdmin, verifyAutomation: store.verifyAutomation,
      }).fetch(request, env);
    } finally {
      await sql.end({ timeout: 0 }).catch(() => {});
    }
  },
};

export default sourceMutationWorker;
