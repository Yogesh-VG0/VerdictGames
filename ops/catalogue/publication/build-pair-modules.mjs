import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';

const maxScriptBytes = 6 * 1024 * 1024;
const maxCompressedBytes = 3 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// The caller must finish verifying the signed predecessor, static checkpoint,
// visibility fence and route pins before passing in the regenerated pair.
export async function buildPairModules({draft,handoff}, esbuildModule, root=process.cwd()) {
  const {build}=await import(pathToFileURL(esbuildModule).href);
  const {release,candidate}=draft;
  const previous=handoff.old;
  assert.equal(candidate.successor.generation,release.generation);
  assert.equal(previous.generation,candidate.active.generation);
  const recovery={...release,documentGeneration:release.generation,
    generation:candidate.servingRollback.release.generation};
  const options={absWorkingDir:root,define:handoff.define,format:'esm',bundle:true,minify:true,write:false,
    external:['cloudflare:workers','node:*']};
  const render={
    successor: 'import {createHandoffDocuments} from "./ops/catalogue/publication/current-public-documents.mjs";' +
      'export default createHandoffDocuments('+JSON.stringify(release)+','+JSON.stringify(previous)+');',
    recovery: 'import {createCurrentPublicDocuments} from "./ops/catalogue/publication/current-public-documents.mjs";' +
      'export default createCurrentPublicDocuments('+JSON.stringify(recovery)+');',
    admission: 'export {CatalogueReadAdmission} from "./ops/catalogue/edge/shell-admission.mjs";' +
      'export default {fetch(){return new Response(null,{status:404})}}',
  };
  const modules={};
  for(const [name,contents] of Object.entries(render)) {
    const result=await build({...options,stdin:{resolveDir:root,contents}});
    assert.equal(result.outputFiles.length,1);
    const bytes=result.outputFiles[0].contents;
    assert.ok(bytes.length>0 && bytes.length<=maxScriptBytes,'Worker module exceeds transfer limit');
    const compressed=gzipSync(bytes);
    assert.ok(compressed.length<maxCompressedBytes,'Compressed Worker module exceeds transfer limit');
    modules[name]={contentSha256:digest(bytes),bytes:bytes.length,gzip:compressed.toString('base64')};
  }
  return modules;
}
