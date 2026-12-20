import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

export async function buildOfflineRanking(incumbent, esbuild, apiScope) {
  const { build } = await import(pathToFileURL(esbuild).href);
  const exports = apiScope ? `export { precomputeRelatedRankings } from "./src/lib/services/relatedGames.ts";
    export { extractSystemRequirements } from "./src/lib/external/steam.ts";`
    : `export { precomputeRelatedGames } from "./src/lib/services/relatedGames.ts";`;
  const bundle = await build({
    absWorkingDir: resolve(incumbent),
    stdin: { contents: exports, resolveDir: resolve(incumbent) },
    tsconfig: resolve(incumbent, "tsconfig.json"), bundle: true, format: "esm", platform: "node", write: false,
    plugins: [{ name: "offline-ranking", setup(context) {
      context.onResolve({ filter: /^(next\/cache|@\/lib\/supabase\/public|@\/lib\/utils\/providerUsage)$/ },
        ({ path }) => ({ path, namespace: "no-origin" }));
      context.onLoad({ filter: /.*/, namespace: "no-origin" }, () => ({
        contents: "export const unstable_cache = fn=>fn; export const hasPublicSupabaseEnv = ()=>false;" +
          "export const getPublicSupabase = ()=>{throw Error('Offline ranking attempted a database read')};" +
          "export const recordProviderUsage = ()=>{throw Error('Offline preparation attempted a provider call')};",
      }));
    } }],
  });
  return Buffer.from(bundle.outputFiles[0].contents);
}

export async function offlineRanking(incumbent, esbuild, apiScope, expected) {
  const bytes = await buildOfflineRanking(incumbent, esbuild, apiScope);
  if (expected !== undefined) {
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Frozen ranking bundle changed');
  }
  return import("data:text/javascript;base64," + bytes.toString("base64"));
}
