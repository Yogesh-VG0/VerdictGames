// Hash only the public game projection. Never persist a member or account.
export async function rowDigest(row) {
  const bytes=new TextEncoder().encode(JSON.stringify(Object.keys(row).sort().map(k=>[k,row[k]])));
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))));
}
