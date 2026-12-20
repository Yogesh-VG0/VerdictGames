import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';
import { CatalogueReadAdmission as ExistingAdmission } from './read-admission-object.mjs';
import { admittedCatalogue, shellWindow } from './read-admission.mjs';
import { midnightProbe, closeMidnight } from './midnight-projection.mjs';
import { admissionGeneration, shellProbes } from './shell-probes.mjs';

// Export in place of the existing class on the SAME namespace only. Never
// cache a visibility decision. Join callers only before the query starts.
export class CatalogueReadAdmission extends ExistingAdmission {
  // admissionGeneration bounds both maps to three pins. No pending read
  // or unspent hold may migrate between them. SQLite still meters all lanes.
  #waiting=new Map();
  #probes=new Map();

  close(start) {
    super.close(start);
    closeMidnight(this.ctx.storage.sql,start);
  }

  async confirmShell(generation, start) {
    if (this.ctx.id.name !== 'catalogue-r4-projection' || this.env.SHELL_GROUP_VISIBILITY !== '1' ||
        !admissionGeneration(this.env,generation) ||
        !/^[a-f0-9]{64}$/.test(generation) || shellWindow(Date.now())?.start !== start) return false;
    let batch = this.#waiting.get(generation);
    if (!batch) {
      batch = { generation, start, count: 0 };
      this.#waiting.set(generation,batch);
      batch.result = this.#flush(batch);
    }
    if (batch.generation !== generation || batch.start !== start || batch.count >= 32) return false;
    batch.count++;
    return await batch.result && admissionGeneration(this.env,generation) && shellWindow(Date.now())?.start===start;
  }

  async #flush(batch) {
    try {
      await new Promise(resolve => setTimeout(resolve, 8));
      this.#waiting.delete(batch.generation);
      const { generation, start } = batch;
      const window = shellWindow(Date.now());
      if (!window || window.start !== start || !admissionGeneration(this.env,generation)) return false;
      if (window.midnight) {
        // The old pool cannot pay for reads at the day boundary.
        this.#probes.clear();
        if (this.env.SHELL_METERED_PROBES !== '1') return false;
        return await midnightProbe(this.ctx.storage,this.env.VISIBILITY,generation,start);
      }
      if (this.env.SHELL_METERED_PROBES === '1') {
        if(!this.#probes.has(generation))this.#probes.set(generation,shellProbes(this,this.ctx.storage.sql,this.env.VISIBILITY,
          this.env.SHELL_EXACT_TWO_ROW_PROBES === '1'));
        return await this.#probes.get(generation)(generation,start);
      }
      const grant = this.reserve('projection',start);
      if (!grant.ok) return false;
      const db = admittedCatalogue(this.env.VISIBILITY,{...grant,stub:this,deadline:window.deadline});
      return await visibilityPermitsServing(db,generation,generation) && Date.now()<window.deadline;
    } finally {
      if (this.#waiting.get(batch.generation)===batch) this.#waiting.delete(batch.generation);
    }
  }
}
