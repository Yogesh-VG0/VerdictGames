import {cloudflareRouteIdentity, verifiedFrozenControls, verifyCloudflareRouting} from './cloudflare-routing.mjs';
import { checkRuntimeReferences } from './verified-client-assets.mjs';
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { verifySourceMutationPrefix } from "../transactions/guarded-source-mutations.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { validSourceBinding, verifyDirtyPublicationSource } from "./read-dirty-public-projection.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const canonicalOrigin = "https://www.verdict.games";
const productionAliases = ["www.verdict.games", "verdict.games"];
const deploymentId = /^dpl_[a-zA-Z0-9]{6,}$/;
const deploymentHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;
const cfRoot = "https://api.cloudflare.com/client/v4";
const sourceAddress = /^[a-z0-9]{20}$/;

async function providerJson(send, url, token, body, provider, timeoutMs = 8000) {
  assert.ok(token, `Missing ${provider} credential`);
  const response = await send(url, { method: body ? "POST" : "GET", redirect: "manual",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
    signal: AbortSignal.timeout(timeoutMs), ...(body && { body: JSON.stringify(body) }) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${provider} returned HTTP ${response.status}`);
  }
  return { value: await response.json(), date: response.headers.get("date") };
}

export function createPublicationD1({ accountId, databaseId, readToken, writeToken, send = fetch, readBudget, defaultReadRows = 16_000, stagingReads = false }) {
  assert.ok(/^[a-f0-9]{32}$/.test(accountId ?? "") && uuid.test(databaseId ?? ""), "Invalid publication D1 binding");
  const url = `${cfRoot}/accounts/${accountId}/d1/database/${databaseId}/query`;
  async function query(statements) {
    assert.ok(statements.length > 0 && statements.length <= 40, "Invalid publication D1 batch");
    const writing = statements.some(row => !/^SELECT\b/i.test(row.sql.trim()));
    const token = writing ? writeToken : readToken;
    const allowances = statements.map(statement => {
      if (statement.maxRowsRead !== undefined) return statement.maxRowsRead;
      if (/^INSERT\s+INTO\s+\w+\s*(?:\([^;]+?\)\s*)?VALUES\s*\(/i.test(statement.sql.trim()) &&
          !/\bSELECT\b/i.test(statement.sql)) return 256;
      return defaultReadRows;
    });
    const finish = readBudget?.book(allowances.reduce((sum, allowance) => sum + allowance, 0));
    const requests = statements.map(({ sql, params }) => ({ sql, params }));
    // Archive payload pages may be slow across regions. Allow more time on
    // metered, read-only staging requests. Never replay a timed-out request
    // or release its unresolved reservation. Write deadlines are unchanged.
    // Browse reads full game details in bounded pages after activation.
    // Give these metered pages the archive allowance within the same 180s
    // Browse budget. No write, batch or unmetered read gets extra time.
    const page = statements[0];
    const browse = page.sql === 'SELECT id,slug,detail FROM game WHERE id>? ORDER BY id LIMIT ?' &&
      page.maxRowsRead === 132 && page.params?.[1] === 128;
    const archive = (stagingReads || browse) && readBudget && !writing && statements.length === 1 &&
      page.maxRowsRead !== undefined;
    const { value } = await providerJson(send, url, token,
      requests.length === 1 ? requests[0] : { batch: requests }, "D1", archive ? 25_000 : 8_000);
    assert.ok(value.success === true && value.result?.length === statements.length &&
      value.result.every(row => row.success === true && Array.isArray(row.results) &&
        Number.isSafeInteger(row.meta?.rows_written) && (writing || row.meta.rows_written === 0)),
    "D1 did not return complete metered results");
    if (finish) {
      const reads = value.result.map(row => row.meta.rows_read);
      finish(reads.every((rows, index) => Number.isSafeInteger(rows) && rows >= 0 && rows <= allowances[index])
        ? reads.reduce((sum, rows) => sum + rows, 0) : undefined);
    }
    return value.result;
  }
  return {
    prepare(sql, maxRowsRead) {
      assert.ok(maxRowsRead === undefined || Number.isSafeInteger(maxRowsRead) && maxRowsRead > 0 && maxRowsRead <= 250_000);
      return { bind(...params) {
        const statement = { sql, params, ...(maxRowsRead && { maxRowsRead }) };
        const all = async () => (await query([statement]))[0];
        return { statement, all, first: async () => (await all()).results[0] ?? null };
      } };
    },
    batch: statements => query(statements.map(row => row.statement)),
  };
}

export class IdleDayProbeError extends Error {}

export async function readPublicationQuota({ accountId, analyticsToken, billingToken, workersFreeProductId, otherSubscriptionIds,
  idleDayProbe, waitForRollover,
  send = fetch, clock = Date.now }) {
  assert.ok(/^[a-f0-9]{32}$/.test(accountId ?? "") && Array.isArray(otherSubscriptionIds) &&
    otherSubscriptionIds.every(id => typeof id === "string" && /^[a-z0-9_]+$/.test(id) && !/worker|pages|durable|\bd1\b/i.test(id)),
    "Workers Free billing verification is unconfigured");
  const utcDay = new Date(clock()).toISOString().slice(0, 10);
  const query = "query($account:String!,$day:Date!){viewer{accounts(filter:{accountTag:$account}){daily:d1AnalyticsAdaptiveGroups(filter:{date:$day},limit:2){dimensions{date} sum{rowsWritten rowsRead}}}}}";
  const [billing, analytics] = await Promise.all([
    providerJson(send, `${cfRoot}/accounts/${accountId}/subscriptions`, billingToken, null, "Cloudflare subscriptions"),
    providerJson(send, `${cfRoot}/graphql`, analyticsToken, { query, variables: { account: accountId, day: utcDay } }, "D1 analytics"),
  ]);
  // Cloudflare represents this account's Workers Free plan without an active
  // Workers subscription. Verify the complete list and fail on any new product.
  const subscriptions = billing.value.result;
  const complete = billing.value.success === true && Array.isArray(subscriptions) &&
    (billing.value.result_info?.total_pages ?? 1) === 1 &&
    (billing.value.result_info?.total_count ?? subscriptions.length) === subscriptions.length;
  const plan = complete && subscriptions.every(item => ["Cancelled", "Expired"].includes(item.state) ||
    otherSubscriptionIds.includes(item.rate_plan?.id) || (item.rate_plan?.id === workersFreeProductId &&
    typeof workersFreeProductId === "string" && item.price === 0 && ["Provisioned", "Paid"].includes(item.state))) ? "free" : null;
  const accounts = analytics.value.data?.viewer?.accounts;
  // An idle UTC day can have no analytics bucket at all. This is never
  // evidence of unused quota. Only a scheduled stage may issue one fixed
  // constant projection to seed telemetry. The next slot must recheck everything.
  if ((idleDayProbe || waitForRollover) && plan === 'free' && !analytics.value.errors?.length &&
      Array.isArray(accounts) && accounts.length === 1 &&
      Array.isArray(accounts[0].daily) && accounts[0].daily.length === 0 &&
      Number.isFinite(Date.parse(analytics.date)) && Math.abs(clock()-Date.parse(analytics.date)) < 60_000 &&
      new Date(Date.parse(analytics.date)).toISOString().slice(0,10) === utcDay &&
      new Date(clock()).toISOString().slice(0,10) === utcDay) {
    // During rollover, allow analytics to catch up before any reservation.
    // Re-read both billing and usage once. Never interpret absence as zero.
    if (waitForRollover && !idleDayProbe && clock() - Date.parse(utcDay+'T00:00:00Z') < 600_000) {
      await waitForRollover(90_000);
      assert.equal(new Date(clock()).toISOString().slice(0,10), utcDay);
      return readPublicationQuota({accountId, analyticsToken, billingToken, workersFreeProductId,
        otherSubscriptionIds, send, clock});
    }
    assert.ok(idleDayProbe, 'Complete Workers Free quota readback is unavailable');
    const db = createPublicationD1({ accountId, databaseId: idleDayProbe.databaseId,
      readToken: idleDayProbe.readToken, send });
    const result = await db.prepare("SELECT 1 AS probe FROM visibility_epoch LIMIT 1", 1).bind().all();
    assert.ok(result.meta.rows_read === 1 && result.results.length === 1 && result.results[0].probe === 1,
      'Unexpected D1 metering probe result');
    throw new IdleDayProbeError('Waiting for account analytics');
  }
  const usage = accounts?.length === 1 && accounts[0].daily?.length === 1 &&
    accounts[0].daily[0]?.dimensions?.date === utcDay ? accounts[0].daily[0].sum : null;
  assert.ok(plan === "free" && !analytics.value.errors?.length && Number.isSafeInteger(usage?.rowsWritten) &&
    Number.isSafeInteger(usage.rowsRead) && usage.rowsWritten >= 0 && usage.rowsRead >= 0 && usage.rowsRead < 4_000_000,
  "Complete Workers Free quota readback is unavailable");
  return { observedAt: analytics.date, scope: "account", plan, utcDay, rowsWritten: usage.rowsWritten, rowsRead: usage.rowsRead };
}

export function publicationSourceAddress(value, projectRef, sessionPoolerHost) {
  assert.ok(sourceAddress.test(projectRef ?? ""), "Invalid publication source project");
  const url = new URL(value);
  const reader = /^(?:catalogue_projection_capture|catalogue_publisher_probe)$/;
  const direct = url.hostname === `db.${projectRef}.supabase.co` && reader.test(url.username);
  const session = typeof sessionPoolerHost === "string" && sessionPoolerHost.endsWith(".pooler.supabase.com") &&
    url.hostname === sessionPoolerHost && url.username.endsWith(`.${projectRef}`) && reader.test(url.username.split(".")[0]);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) && (direct || session) &&
    ["", "5432"].includes(url.port) && url.pathname === "/postgres" && url.password,
  "Source reader must use a pinned project endpoint and restricted login");
  url.search = "";
  return url.href;
}

/** Only system-catalogue rows are read. Tuple revisions detect reinstalls or
 * toggles of the reviewed freeze and deny controls during a sealed interval. */
export async function readPublicationSourceControls(sql) {
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    const triggers = await tx`SELECT n.nspname,c.relname,t.tgname,t.tgenabled,t.xmin::text AS trigger_xid,
      p.xmin::text AS function_xid,pg_get_triggerdef(t.oid) AS definition,pg_get_functiondef(p.oid) AS function_definition
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgname LIKE 'scoped_publication_%' ORDER BY n.nspname,c.relname,t.tgname`;
    const policies = await tx`SELECT c.relname,c.relrowsecurity,p.polpermissive,p.polcmd,p.xmin::text AS policy_xid,
      (SELECT array_agg(rolname::text ORDER BY rolname) FROM pg_roles WHERE oid=ANY(p.polroles)) AS roles,
      pg_get_expr(p.polqual,p.polrelid) AS definition FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE c.relnamespace='public'::regnamespace AND p.polname='scoped_public_catalogue_read' ORDER BY c.relname`;
    const [capture] = await tx`SELECT count(*)::int AS enabled FROM pg_trigger WHERE NOT tgisinternal
      AND tgenabled<>'D' AND (tgname LIKE 'catalogue_capture%' OR tgname LIKE 'catalogue_dirty%')`;
    const restricted = triggers.length === 5 && triggers.every(row => row.tgenabled === "A") && policies.length === 5 &&
      policies.every(row => row.relrowsecurity === true && row.polpermissive === false && row.polcmd === "r" &&
        row.roles?.join(",") === "anon,authenticated") && capture?.enabled === 0;
    return { restricted, sha256: migrationDigest({ triggers, policies, capture }) };
  });
}

export async function openPublicationSource(config, env) {
  const address = publicationSourceAddress(env.CATALOGUE_PUBLISHER_SOURCE_URL, config.sourceProjectRef, config.sourceSessionPoolerHost);
  const ca = env.CATALOGUE_PUBLISHER_SOURCE_CA;
  const { default: postgres } = await import("postgres");
  return postgres(address, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false,
    ssl: { rejectUnauthorized: true, ...(ca && { ca }) }, connection: { application_name: "verdict-hosted-publication-proof" } });
}

export async function verifyPublicationSource(candidate, sql, visibility, clock = Date.now) {
  const { source, active, successor, kind, plan, from } = candidate;
  const now = clock();
  assert.ok(Number.isSafeInteger(source?.sealedAt) && source.sealedAt <= from && source.sealedAt <= now &&
    source.projectionSha256 === successor.projectionSha256 && source.controlsSha256 === successor.sourceControlsSha256,
  "Source seal differs from the candidate");
  const controls = await readPublicationSourceControls(sql);
  assert.equal(controls.sha256, source.controlsSha256, "Source controls drifted since the sealed projection");
  if (source.kind === "frozen-projection") {
    assert.ok(controls.restricted && source.complete === true &&
      (kind !== "renewal" || active.projectionSha256 === source.projectionSha256), "Frozen source evidence is incomplete");
  } else {
    const window = plan?.manifest.dirtySource;
    assert.ok(kind === "generation" && source.kind === "dirty-projection" && validSourceBinding(window?.sourceBinding) &&
      await verifyDirtyPublicationSource(sql, window.before, window.sourceBinding) &&
      await verifySourceMutationPrefix(visibility, window.before, successor.epoch), "Dirty source cutoff or mutation prefix advanced");
  }
  return { checkedAt: clock(), generation: successor.generation, projectionSha256: source.projectionSha256,
    controlsSha256: controls.sha256, restrictionsActive: controls.restricted };
}

export async function verifyStagedWorker(cloud, version, config, clock = Date.now) {
  const got = await cloud.readVersion(version.workerVersion);
  const resources = got.resources;
  const bindings = Object.fromEntries((resources?.bindings ?? []).map(binding => [binding.name, binding]));
  const text = name => bindings[name]?.type === "plain_text" ? bindings[name].text : null;
  assert.ok(typeof version.workerContentEtag === "string" && resources?.script?.etag === version.workerContentEtag &&
    resources.script.handlers?.includes("fetch") && text("PUBLIC_CATALOGUE_GENERATION") === version.generation &&
    text("PUBLICATION_ASSET_SHA256") === version.assetSha256 &&
    text("PUBLICATION_SITEMAP_SHA256") === version.sitemapSha256 &&
    text("PUBLICATION_EXPIRES_AT") === String(version.expiresAt) &&
    text("PUBLICATION_WORKER_FIRST") === "1" && bindings.VISIBILITY?.type === "d1" &&
    bindings.VISIBILITY.id === config.visibilityDatabaseId && bindings.ASSETS?.type === "assets" &&
    resources.script_runtime?.assets?.raw_run_worker_first === true &&
    resources.script_runtime.assets.serve_directly === false,
  "Staged Worker bindings differ from the uploaded, certified serving bundle");
  return { checkedAt: clock(), ...version, workerFirst: true };
}

const vercelReadScopes = new Set(["read:integration-configuration", "read:deployment", "read:project"]);

export async function readRoutingCredential(config, env) {
  if (Object.hasOwn(config, 'cloudflareRouting')) {
    cloudflareRouteIdentity(config);
    const token = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
    assert.ok(token, 'Missing Cloudflare routing read credential');
    return token;
  }
  return readVercelPublicationToken(config, env.CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET);
}

export async function readVercelPublicationToken(config, clientSecret, send = fetch) {
  const { vercelIntegrationId, vercelInstallationId, vercelTeamId, vercelProjectId } = config;
  assert.ok(/^oac_[a-zA-Z0-9]+$/.test(vercelIntegrationId ?? "") && /^icfg_[a-zA-Z0-9]+$/.test(vercelInstallationId ?? "") &&
    /^team_[a-zA-Z0-9]+$/.test(vercelTeamId ?? "") && /^prj_[a-zA-Z0-9]+$/.test(vercelProjectId ?? "") && clientSecret?.trim(),
  "Protected Vercel integration configuration is incomplete");
  const credentials = Buffer.from(`${vercelIntegrationId}:${clientSecret.trim()}`).toString("base64");
  const response = await send(new URL("https://api.vercel.com/v2/oauth/access_token"), {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
    headers: { Authorization: `Basic ${credentials}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", installation_id: vercelInstallationId }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Vercel integration token returned HTTP ${response.status}`);
  }
  const token = await response.json();
  const scopes = typeof token.scope === "string" ? token.scope.trim().split(/[ ,]+/) : [];
  assert.ok(typeof token.access_token === "string" && token.access_token.length > 0 && token.token_type?.toLowerCase() === "bearer" &&
    token.installation_id === vercelInstallationId && token.team_id === vercelTeamId &&
    Number.isSafeInteger(token.expires_in) && token.expires_in >= 300 && token.expires_in <= 3600 &&
    scopes.every(scope => vercelReadScopes.has(scope)) && scopes.includes("read:deployment") && scopes.includes("read:project"),
  "Vercel issued a token outside the pinned read-only installation");
  const url = new URL(`https://api.vercel.com/v1/integrations/configuration/${vercelInstallationId}`);
  url.searchParams.set("teamId", vercelTeamId);
  const { value: installation } = await providerJson(send, url, token.access_token, null, "Vercel installation");
  assert.ok(installation.id === vercelInstallationId && installation.integrationId === vercelIntegrationId &&
    installation.ownerId === vercelTeamId && !installation.disabledAt && !installation.deletedAt &&
    installation.projectSelection === "selected" && installation.projects?.length === 1 &&
    installation.projects[0] === vercelProjectId && Array.isArray(installation.scopes) &&
    installation.scopes.every(scope => vercelReadScopes.has(scope)),
  "Vercel installation has unexpected access for the catalogue publisher");
  return token.access_token;
}

export async function verifyPublicationRouting(config, vercelToken, release, send = fetch) {
  if (Object.hasOwn(config, 'cloudflareRouting')) return verifyCloudflareRouting(config,vercelToken,release,send);
  assert.ok(/^prj_[a-zA-Z0-9]+$/.test(config.vercelProjectId ?? "") && /^team_[a-zA-Z0-9]+$/.test(config.vercelTeamId ?? "") &&
    (release === undefined || deploymentId.test(release.routingVersion)), "Missing pinned Vercel routing identity");
  async function read(path) {
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", config.vercelTeamId);
    return (await providerJson(send, url, vercelToken, null, "Vercel routing readback")).value;
  }
  const deployments = await Promise.all(productionAliases.map(domain => read(`/v13/deployments/${domain}`)));
  const [deployment] = deployments;
  assert.ok(deployments.every(item => deploymentId.test(item?.id ?? "") && item.id === deployment.id &&
    item.project?.id === config.vercelProjectId && item.target === "production" && item.readyState === "READY" &&
    deploymentHost.test(item.url ?? "") && item.url === deployment.url) &&
    (!release || deployment.id === release.routingVersion), "Production aliases differ from the pinned route release");
  const aliases = await read(`/v2/deployments/${deployment.id}/aliases`);
  assert.ok(Array.isArray(aliases.aliases) && productionAliases.every(domain => aliases.aliases.some(alias => alias.alias === domain)),
    "Production aliases differ from the pinned route release");
  return { routingVersion: deployment.id, origin: `https://${deployment.url}` };
}

function noStore(response) {
  return /\bno-store\b/i.test(response.headers.get("cache-control") ?? "");
}

/** Only visible bytes can still be propagating. An unsafe readback,
 * a changed certificate or an expired window needs reconciliation. */
export async function readCertifiedComparison({ slug, gameId, peer, peerId, certificate, headers }, send = fetch) {
  assert.match(slug ?? '', /^[a-z0-9-]{1,100}$/);
  assert.match(gameId ?? '', uuid);
  assert.match(certificate ?? '', /^[a-f0-9]{64}$/);
  if (peer !== undefined) {
    assert.match(peer, /^[a-z0-9-]{1,100}$/);
    assert.match(peerId ?? '', uuid);
    assert.ok(slug < peer && gameId !== peerId, 'Expected an exact ordered publication pair');
  }
  const query = new URLSearchParams({ g1: slug, g2: peer ?? slug });
  const response = await send(canonicalOrigin + '/api/compare?' + query, {
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(6500), headers,
  });
  if (!response.ok || response.headers.get('x-verdict-projection-certificate') !== certificate ||
      (headers && response.headers.get('x-verdict-projection-admission') !== 'reserved') ||
      !response.headers.get('cache-control')?.includes('no-store')) {
    await response.body?.cancel();
    return null;
  }
  const json = await response.json();
  const { game1, game2 } = json?.data ?? {};
  if (json?.success !== true || game1?.id !== gameId || game1.slug !== slug ||
      game2?.id !== (peerId ?? gameId) || game2.slug !== (peer ?? slug)) return null;
  return peer ? [game1, game2] : game1;
}

function publicationProjectionEndpoint(origin, proof) {
  assert.ok(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin ?? ''),
    'The protected projection origin is unavailable');
  assert.ok(/^[a-f0-9]{64}$/.test(proof ?? ''), 'The protected projection credential is unavailable');
  return origin + '/api/internal/publication-projection';
}

export async function readPublicationProjectionCapacity(origin, proof, send = fetch) {
  const response = await send(publicationProjectionEndpoint(origin, proof), {
    method: 'HEAD', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(6500),
    headers: { Authorization: 'Bearer ' + proof },
  });
  await response.body?.cancel();
  return response.status === 204 && response.headers.get('cache-control')?.includes('no-store') === true;
}

export function createPublicationProjectionReservation(origin, proof, candidate, { slug, gameId, peer, peerId, active, successor }, send = fetch) {
  const sha = /^[a-f0-9]{64}$/;
  const endpoint = publicationProjectionEndpoint(origin, proof);
  assert.ok([candidate, active, successor].every(value => sha.test(value ?? '')) && /^[a-z0-9-]{1,100}$/.test(slug ?? ''),
    'The signed projection scope is invalid');
  if (peer !== undefined) {
    assert.match(peer, /^[a-z0-9-]{1,100}$/);
    assert.ok(slug < peer && uuid.test(gameId ?? '') && uuid.test(peerId ?? '') && gameId !== peerId,
      'The signed publication pair is invalid');
  }
  const query = new URLSearchParams({ candidate, active, successor, slug,
    ...(peer && { peer, ids: [gameId, peerId].join(',') }) });
  return async (minimum = 3) => {
    assert.ok(minimum === 2 || minimum === 3);
    const response = await send(endpoint + '?' + query + '&minimum=' + minimum, {
      method: 'POST', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(6500),
      headers: { Authorization: 'Bearer ' + proof },
    });
    await response.body?.cancel();
    if (response.status === 429 && response.headers.get('x-verdict-publication-admission') === 'daily-limit' &&
        response.headers.get('cache-control')?.includes('no-store')) return 'daily-limit';
    return response.status === 204;
  };
}

export async function waitForPublicationReadback({ read, ownsRelease, deadline, clock = Date.now, pause = delay }) {
  for (const wait of [0, 4_000, 8_000, 16_000, 24_000]) {
    if (clock() + wait >= deadline) return false;
    if (wait) {
      await pause(wait);
      if (clock() >= deadline || !await ownsRelease()) return false;
    }
    const result = await read();
    if (result !== 'settling') return result === 'accepted';
  }
  return false;
}

export async function checkPublicationSitemap(release, send = fetch) {
  const response = await send(canonicalOrigin + "/sitemap-catalogue.xml", { method: "GET", redirect: "manual",
    cache: "no-store", headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(6_000) });
  const limit = 2 * 1024 * 1024;
  if (response.status !== 200 || !noStore(response) || response.headers.get("x-verdict-generation") !== release.generation) {
    await response.body?.cancel();
    return false;
  }
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) return false;
    hash.update(chunk);
  }
  return bytes > 0 && hash.digest("hex") === release.sitemapSha256;
}

async function checkChangedDocument(response, release, expected, runtime = false) {
  if (response.status !== 200 || !noStore(response) || response.headers.get("x-verdict-generation") !== release.generation ||
      !response.headers.get("content-type")?.startsWith("text/html") || !response.body) {
    await response.body?.cancel();
    return false;
  }
  const hash = createHash("sha256");
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 2 * 1024 * 1024) return false;
    hash.update(chunk);
    if (runtime) chunks.push(chunk);
  }
  if (length === 0 || hash.digest("hex") !== expected) return null;
  if (!runtime) return [];
  const html = Buffer.concat(chunks).toString('utf8');
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/catalogue-runtime\/_next\/static\/[A-Za-z0-9_./%\[\]-]+\.(?:js|css|woff2?|ttf))(?:\?[^"\s]*)?"/g)]
    .map(([, path]) => path))];
  return assets.length > 0 && assets.length <= 96 ? assets : null;
}

export function publicationCanaries(config, routing, canaries, send = fetch, { runtimeHashes, maxChangedDocuments = 3, reportDenialFailure = console.warn } = {}) {
  const cloudflare = Object.hasOwn(config, 'cloudflareRouting');
  if (cloudflare) assert.ok(routing.routingVersion === cloudflareRouteIdentity(config) && routing.origin === 'https://verdict.games',
    'Cloudflare canary identity mismatch');
  const origins = { canonical: canonicalOrigin, edge: config.workerOrigin, direct: routing.origin };
  for (const [name, value] of Object.entries(origins)) {
    const origin = new URL(value);
    assert.ok(origin.protocol === "https:" && origin.origin === value &&
      (name === "canonical" || (name === "direct" && cloudflare) || origin.hostname.endsWith(name === "edge" ? ".workers.dev" : ".vercel.app")),
    "Unexpected production canary origin");
  }
  const visible = canaries.visible;
  const denied = canaries.denied;
  const changed = Object.entries(canaries.changedDocuments ?? {});
  const runtime = canaries.runtime === true;
  const scoped = /^\/(?:game\/[a-z0-9-]{1,100}|developers\/[a-z0-9_-]{1,150})$/;
  assert.ok(Array.isArray(visible) && visible.length >= 2 && visible.length <= 6 && visible.every(path => scoped.test(path)) &&
    visible.some(path => path.startsWith("/game/")) && visible.some(path => path.startsWith("/developers/")) &&
    Array.isArray(denied) && denied.length > 0 && denied.length <= 25 && denied.every(path => scoped.test(path)) &&
    denied.every(path => !visible.includes(path)) && changed.length <= maxChangedDocuments && changed.every(([path, digest]) =>
      scoped.test(path) && visible.includes(path) && /^[a-f0-9]{64}$/.test(digest)), "Incomplete private publication canaries");
  async function read(host, path, method = "HEAD") {
    return send(origins[host] + path, { method, redirect: "manual", cache: "no-store",
      headers: { "cache-control": "no-cache" }, signal: AbortSignal.timeout(6_000) });
  }
  function deniedResponse(response, host) {
    if (!noStore(response)) return false;
    if ([404, 410, 451, 503].includes(response.status)) return true;
    // The pinned deployment origin can redirect anonymous visitors to Vercel
    // Authentication. Canonical, edge and protected fallback denials still
    // require a terminal denial response. Never follow or forward credentials.
    if (host !== "direct" || response.status !== 302 || response.headers.get("server") !== "Vercel") return false;
    const target = URL.parse(response.headers.get("location") ?? "");
    return target?.origin === "https://vercel.com" && target.pathname === "/sso-api";
  }
  async function checkDenials() {
    for (let offset = 0; offset < denied.length; offset += 3) {
      const targets = denied.slice(offset, offset + 3).flatMap(path =>
        [["canonical", path], ["edge", path], ["direct", path], ["canonical", path + "?__vg_incumbent=1"]]);
      const responses = await Promise.all(targets.map(async ([host, path]) => {
        const response = await read(host, path);
        // Cloudflare application services have no public origin. Verify the
        // apex redirects only to this exact path, independently denied above.
        if (cloudflare && host === 'direct') {
          // The verified maintenance router redirects only the apex root.
          // It denies every withdrawal path directly until gateway promotion.
          // Keep the live redirect check and all independent denials mandatory.
          if (routing.expiredClosed === true) {
            if (response.status === 503 && noStore(response) && !response.headers.has('location') &&
                !response.headers.has('set-cookie') && response.headers.get('cdn-cache-control')==='no-store') return null;
          } else if (routing.withdrawalHeld === true) {
            if (response.status === 503 && noStore(response) &&
                !response.headers.has('location') && !response.headers.has('set-cookie') &&
                ['cdn-cache-control','cloudflare-cdn-cache-control'].every(key =>
                  response.headers.get(key) === 'no-store')) return null;
          } else if (response.status === 308 && noStore(response) &&
            response.headers.get('location') === canonicalOrigin + path) return null;
        } else if (deniedResponse(response, host)) return null;
        // Only emit a fixed route class and status. Never log restricted paths or arbitrary headers.
        const route = host === "canonical" && path.includes("?") ? "fallback" : host;
        const disabled = response.status === 402 && response.headers.get("x-vercel-error") === "DEPLOYMENT_DISABLED";
        return route + " HTTP " + response.status + (disabled ? " DEPLOYMENT_DISABLED" : "");
      }));
      const failures = [...new Set(responses.filter(Boolean))];
      if (failures.length) {
        reportDenialFailure("Withdrawal probe failed on " + failures.join(", "));
        return false;
      }
    }
    return true;
  }
  async function checkVisible(release) {
    const responses = await Promise.all(visible.flatMap(path => [read("canonical", path), read("edge", path)]));
    // The frozen Worker serves only the canonical origin through its verified
    // service binding. Its public workers.dev hostname must reject even visible paths.
    const route = config.cloudflareRouting;
    const isolated = cloudflare && route.freezeControls && config[verifiedFrozenControls] === route.freezeControls &&
      route.signedOrigin === release.generation && route.workers.PRIVATE_APPLICATION;
    if (!responses.every((response, index) => {
      if (!noStore(response) || response.headers.has('set-cookie')) return false;
      if (isolated && index % 2 === 1) return response.status === 404 &&
        response.headers.get('cdn-cache-control') === 'no-store' && !response.headers.has('location') &&
        !response.headers.has('x-verdict-generation');
      return response.status === 200 && response.headers.get('x-verdict-generation') === release.generation;
    })) return false;
    const assets = new Set();
    for (const [path, digest] of changed) {
      const references = await checkChangedDocument(await read("canonical", path, "GET"), release, digest, runtime);
      if (!references) return false;
      for (const reference of references) assets.add(reference);
    }
    const paths = [...assets];
    // Only an isolated, verified direct route can serve immutable runtime
    // aliases without generation headers. HTML still needs its generation.
    if (paths.length && route?.clientAssets) {
      if (!isolated || !runtimeHashes || migrationDigest(runtimeHashes) !== release.assetSha256) return false;
      return checkRuntimeReferences(paths, runtimeHashes, send);
    }
    for (let start = 0; start < paths.length; start += 6) {
      const results = await Promise.all(paths.slice(start, start + 6).map(path => read('canonical', path)));
      if (results.some(item => item.status !== 200 || item.headers.get('x-verdict-generation') !== release.generation)) return false;
    }
    return true;
  }
  return { checkDenials, checkVisible, checkSitemap: release => checkPublicationSitemap(release, send) };
}
