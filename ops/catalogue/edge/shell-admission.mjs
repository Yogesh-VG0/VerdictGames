import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';
import { CatalogueReadAdmission as ExistingAdmission } from './read-admission-object.mjs';
import { admittedCatalogue, readWindow } from './read-admission.mjs';
import { admissionGeneration, shellProbes } from './shell-probes.mjs';

// Export in place of the existing class on the SAME namespace only. Never
// cache a visibility decision. Join callers only before the query starts.
export class CatalogueReadAdmission extends ExistingAdmission {
  #waiting;
  #probe;

  async confirmShell(generation, start) {
    if (this.ctx.id.name !== 'catalogue-r4-projection' || this.env.SHELL_GROUP_VISIBILITY !== '1' ||
        !admissionGeneration(this.env,generation) ||
        !/^[a-f0-9]{64}$/.test(generation) || readWindow(Date.now())?.start !== start) return false;
    let batch = this.#waiting;
    if (!batch) {
      batch = { generation, start, count: 0 };
      this.#waiting = batch;
      batch.result = this.#flush(batch);
    }
    if (batch.generation !== generation || batch.start !== start || batch.count >= 32) return false;
    batch.count++;
    return await batch.result && admissionGeneration(this.env,generation) && readWindow(Date.now())?.start===start;
  }

  async #flush(batch) {
    try {
      await new Promise(resolve => setTimeout(resolve, 8));
      this.#waiting = undefined;
      const { generation, start } = batch;
      const window = readWindow(Date.now());
      if (!window || window.start !== start) return false;
      if (this.env.SHELL_METERED_PROBES === '1') {
        this.#probe ??= shellProbes(this,this.ctx.storage.sql,this.env.VISIBILITY,
          this.env.SHELL_EXACT_TWO_ROW_PROBES === '1');
        return await this.#probe(generation,start);
      }
      const grant = this.reserve('projection',start);
      if (!grant.ok) return false;
      const db = admittedCatalogue(this.env.VISIBILITY,{...grant,stub:this,deadline:window.deadline});
      return await visibilityPermitsServing(db,generation,generation) && Date.now()<window.deadline;
    } finally {
      if (this.#waiting === batch) this.#waiting = undefined;
    }
  }
}
