import {createHash} from 'node:crypto';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const grace=600_000;
const lifetime=86_400_000;
const valid=key=>typeof key==='string' && /^[a-f0-9]{64}$/.test(key);

// Private page bytes only. Neither signed evidence nor recovery archives belong
// here. One local SQL namespace is shared across both release lanes.
export function shellStore(storage,clock=Date.now) {
  const sql=storage.sql;
  sql.exec('CREATE TABLE IF NOT EXISTS shell_bytes(pin TEXT PRIMARY KEY, body BLOB NOT NULL, retain_until INTEGER NOT NULL) WITHOUT ROWID');
  sql.exec('CREATE INDEX IF NOT EXISTS shell_expiry ON shell_bytes(retain_until)');
  const now=()=>{
    const t=clock();
    if(!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(t+lifetime+grace))throw Error('Invalid storage time');
    return t;
  };
  return {
    get(pin){
      if(!valid(pin))throw Error('Invalid page pin');
      const row=sql.exec('SELECT body FROM shell_bytes WHERE pin=? AND retain_until>?',pin,now()).toArray()[0];
      if(!row)return undefined;
      return new Uint8Array(row.body);
    },
    putIfAbsent(pin,bytes,expires){
      const t=now();
      if(!valid(pin)||!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>1048576||
          !Number.isSafeInteger(expires)||expires<=t||expires>t+lifetime||digest(bytes)!==pin)
        throw Error('Invalid page retention request');
      // Avoid retaining the underlying pooled Buffer, which can contain other
      // pages. Never repair a hash mismatch by overwriting a stored value.
      sql.exec('INSERT INTO shell_bytes(pin,body,retain_until) VALUES(?,?,?) ON CONFLICT(pin) DO UPDATE SET retain_until=excluded.retain_until WHERE shell_bytes.retain_until<excluded.retain_until AND shell_bytes.body=excluded.body',
        pin,Uint8Array.from(bytes).buffer,expires+grace);
    },
    prune(){
      sql.exec('DELETE FROM shell_bytes WHERE pin IN (SELECT pin FROM shell_bytes WHERE retain_until<=? ORDER BY retain_until LIMIT 64)',now());
    }
  };
}
