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
  // postgres 4.2 shares modules with the Node transport. Keep the workerd
  // socket entry and resolve its bare builtins through nodejs_compat.
  alias: Object.fromEntries(["crypto", "diagnostics_channel", "fs", "net", "os", "stream", "tls", "util"].map(name => [name, "node:" + name])),
  conditions: ["workerd"], external: ["cloudflare:sockets", "node:*"], platform: "neutral",
  format: "esm", bundle: true, minify: true, metafile: true, write: false,
});
const dependencies = Object.values(result.metafile.outputs).flatMap(output => output.imports);
assert.ok(dependencies.some(item => item.external && item.path === "cloudflare:sockets") &&
  dependencies.every(item => item.external && (item.path === "cloudflare:sockets" || item.path.startsWith("node:"))),
  "Expected the workerd PostgreSQL transport and only Worker runtime imports");
const bundle = result.outputFiles[0].contents;
writeFileSync(output, bundle, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ bytes: bundle.byteLength, sha256: createHash("sha256").update(bundle).digest("hex") }));
