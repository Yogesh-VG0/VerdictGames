import { visibilityPermitsServing } from "../database/withdrawal-ledger.mjs";
import { reserveCatalogueRead } from "./read-admission.mjs";
import { createPreparedCataloguePage } from "./prepared-catalogue-page.mjs";

// The manifest digest must authenticate the entries and their validity
// intervals. The publication pipeline verifies it before binding the pack.
export function bindPreparedCatalogue(pack, clock = Date.now) {
  const pages = new Map();
  for (const entry of pack.entries) {
    if (pages.has(entry.key)) throw new Error("Duplicate prepared catalogue key.");
    pages.set(entry.key, createPreparedCataloguePage({
      ...entry, generation: pack.generation, manifestSha256: pack.manifestSha256,
      bytes: new TextEncoder().encode(entry.body),
    }, {
      clock,
      permits: (generation, digest, env) => visibilityPermitsServing(env.VISIBILITY, generation, digest),
      admit: async (generation, env) => generation === env.READ_ADMISSION_GENERATION &&
        (await reserveCatalogueRead(env.READ_ADMISSION, "relevance")).ok,
    }));
  }
  return async (key, currentGeneration, env) => {
    const serve = pages.get(key);
    return serve ? await serve(key, currentGeneration, env) : null;
  };
}
