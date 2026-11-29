import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifiedDirtyServingPack } from "../publication/publish-dirty-catalogue.mjs";

const [input, esbuild, output] = process.argv.slice(2);
assert.ok(input && esbuild && output, "Expected a dirty publication plan, esbuild module and new bundle path");
const pack = verifiedDirtyServingPack(JSON.parse(readFileSync(input, "utf8")));
const { build } = await import(pathToFileURL(esbuild).href);
const result = await build({
  stdin: {
    contents: `import { createHybridCatalogueWorker } from "./hybrid-catalogue-worker.mjs";
      export { CatalogueReadAdmission } from "./read-admission-object.mjs";
      export default createHybridCatalogueWorker(${JSON.stringify(pack)});`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  bundle: true, format: "esm", write: false, minify: true,
  tsconfig: fileURLToPath(new URL("../../../tsconfig.json", import.meta.url)),
  external: ["cloudflare:workers"], metafile: true,
});
assert.ok(!Object.keys(result.metafile.inputs).some(path => /(?:^|\/)catalogue-worker\.mjs$/.test(path)),
  "Prepared release unexpectedly bundled dynamic catalogue SQL");
const bytes = result.outputFiles[0].contents;
writeFileSync(output, bytes, { flag: "wx" });
console.log(JSON.stringify({ generation: pack.generation, entries: pack.entries.length, bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex") }));
