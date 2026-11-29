import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const [esbuildPath, output] = process.argv.slice(2);
assert.ok(esbuildPath && output, "Supply the installed esbuild module and a new private bundle path");
const { build } = await import(pathToFileURL(esbuildPath));
const result = await build({
  entryPoints: [fileURLToPath(new URL("./source-mutation-entry.mjs", import.meta.url))],
  nodePaths: [fileURLToPath(new URL("../../../node_modules", import.meta.url))],
  conditions: ["workerd"], external: ["cloudflare:sockets", "node:*"], platform: "neutral",
  format: "esm", bundle: true, minify: true, write: false,
});
const bundle = result.outputFiles[0].contents;
writeFileSync(output, bundle, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ bytes: bundle.byteLength, sha256: createHash("sha256").update(bundle).digest("hex") }));
