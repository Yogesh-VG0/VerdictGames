const repositoryId = 1171551215;
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

function base64url(data) {
  return btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function encodeJson(value) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

export async function dispatchCredential(env, send, now) {
  const { GITHUB_ACTIONS_DISPATCH_TOKEN: trialToken, GITHUB_DISPATCH_APP_CLIENT_ID: client,
    GITHUB_DISPATCH_APP_INSTALLATION_ID: installation, GITHUB_DISPATCH_APP_PRIVATE_KEY: pem } = env;
  if (!client && !installation && !pem) return trialToken;
  if (!/^[A-Za-z0-9_.]{8,80}$/.test(client ?? "") || !/^\d{1,20}$/.test(installation ?? "") ||
      !pem?.startsWith("-----BEGIN PRIVATE KEY-----")) {
    throw new Error("GitHub App dispatch credentials are incomplete");
  }

  const clean = pem.trim().match(/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----$/);
  if (!clean || clean[1].length > 8192) throw new Error("GitHub App dispatch key is malformed");
  const privateKey = Uint8Array.from(atob(clean[1].replace(/\s/g, "")), character => character.charCodeAt(0));
  let key;
  try {
    key = await crypto.subtle.importKey("pkcs8", privateKey, algorithm, false, ["sign"]);
  } finally {
    privateKey.fill(0);
  }
  const time = Math.floor(now() / 1000);
  const unsigned = encodeJson({ alg: "RS256", typ: "JWT" }) + "." +
    encodeJson({ iat: time - 60, exp: time + 300, iss: client });
  const signature = await crypto.subtle.sign(algorithm.name, key, new TextEncoder().encode(unsigned));
  const response = await send(`https://api.github.com/app/installations/${installation}/access_tokens`, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(8_000),
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${unsigned}.${base64url(new Uint8Array(signature))}`,
      "Content-Type": "application/json", "User-Agent": "VerdictGames-maintenance-cron", "X-GitHub-Api-Version": "2026-03-10" },
    body: JSON.stringify({ repository_ids: [repositoryId], permissions: { actions: "write" } }),
  });
  if (response.status !== 201) {
    await response.body?.cancel();
    throw new Error(`GitHub App installation token HTTP ${response.status}`);
  }
  const result = await response.json();
  if (typeof result.token !== "string" || !result.token || result.permissions?.actions !== "write" ||
      Object.keys(result.permissions).some(name => name !== "actions" && name !== "metadata") ||
      (result.permissions.metadata != null && result.permissions.metadata !== "read") ||
      result.repositories?.length !== 1 || result.repositories[0].id !== repositoryId ||
      !(Date.parse(result.expires_at) > now())) {
    throw new Error("GitHub App installation token scope did not verify");
  }
  return result.token;
}
