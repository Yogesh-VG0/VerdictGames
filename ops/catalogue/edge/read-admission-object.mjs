import { DurableObject } from "cloudflare:workers";
import { admissionSchema, reserveLane } from "./read-admission.mjs";

export class CatalogueReadAdmission extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(admissionSchema);
  }

  reserve(lane, expectedStart) {
    return reserveLane(this.ctx.storage.sql, lane, expectedStart);
  }

  close(expectedStart) {
    this.ctx.storage.sql.exec("UPDATE admission SET closed=1 WHERE slot=1 AND day=?", expectedStart);
  }
}
