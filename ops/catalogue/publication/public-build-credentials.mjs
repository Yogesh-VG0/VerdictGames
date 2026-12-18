const publicKey=/^sb_publishable_[A-Za-z0-9_-]{12,256}$/;

// Return only a scalar. Do not pass the provider response through shell
// property expansion or serialize any of its other credentials.
export function selectPublicBuildKey(rows){
  const values=Array.isArray(rows)?rows.filter(row=>row?.type==='publishable'):[];
  if(values.length!==1||typeof values[0].api_key!=='string'||!publicKey.test(values[0].api_key))
    throw Error('Expected exactly one publishable key');
  return values[0].api_key;
}

export function verifyPublicBytes(bytes,forbidden=[]){
  if(typeof bytes!=='string'&&!(bytes instanceof Uint8Array))throw Error('Invalid build input');
  const text=typeof bytes==='string'?bytes:new TextDecoder().decode(bytes);
  const reject=()=>{throw Error('Private credential in build output')};
  if(/sb_secret_[A-Za-z0-9_-]{8,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text))reject();
  for(const secret of forbidden){
    if(typeof secret!=='string'||secret.length<8)throw Error('Invalid credential inventory');
    if(text.includes(secret))reject();
  }
  // Legacy Supabase browser keys are JWTs. Reject all other JWT roles,
  // including session tokens. Never print the offending material.
  for(const [,payload] of text.matchAll(/eyJ[A-Za-z0-9_-]{8,2048}\.([A-Za-z0-9_-]{4,8192})\.[A-Za-z0-9_-]{8,}/g)){
    let role;
    try{
      const b64=payload.replaceAll('-','+').replaceAll('_','/');
      role=JSON.parse(atob(b64)).role;
    }catch{reject()}
    if(role!=='anon')reject();
  }
}
