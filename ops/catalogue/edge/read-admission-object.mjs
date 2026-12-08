import { DurableObject } from "cloudflare:workers";
import { acceptanceAdmissionSchema, admissionSchema, canBookProjectionAcceptance, reserveLane,
  reserveProjectionAcceptance, spendProjectionAcceptance } from "./read-admission.mjs";

export class CatalogueReadAdmission extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(admissionSchema);
    ctx.storage.sql.exec(acceptanceAdmissionSchema);
  }

  reserve(lane, expectedStart) {
    return reserveLane(this.ctx.storage.sql, lane, expectedStart);
  }

  reserveAcceptance(candidate, scope, start, minimum) {
    return this.ctx.storage.transactionSync(() =>
      reserveProjectionAcceptance(this.ctx.storage.sql, candidate, scope, start, Date.now(), minimum));
  }

  canReserveAcceptance(start) {
    return this.ctx.storage.transactionSync(() => canBookProjectionAcceptance(this.ctx.storage.sql, start));
  }

  spendAcceptance(candidate, scope, start) {
    return spendProjectionAcceptance(this.ctx.storage.sql, candidate, scope, start);
  }

  close(expectedStart) {
    this.ctx.storage.sql.exec("UPDATE admission SET closed=1 WHERE slot=1 AND day=?", expectedStart);
  }
}
