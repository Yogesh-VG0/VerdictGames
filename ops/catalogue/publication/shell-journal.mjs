import { shellIdentity } from './renew-query-shell.mjs';
import { requireShellOverlap } from './stage-shell-refresh.mjs';
import { verifyQueryPair } from './partition-queries.mjs';

// Private SQLite-backed Durable Object only. The protected initial publisher
// owns slot 1. This adapter cannot bootstrap, roll back or replace its source.
// verifyActive must check live authority and signatures outside the transaction.
// The synchronous fence rechecks local revocation and routing inside the CAS.
export const journalSchema = [
  'CREATE TABLE IF NOT EXISTS shell_live(slot INTEGER PRIMARY KEY CHECK(slot=1), pin TEXT NOT NULL, receipt TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS shell_stage(parent TEXT PRIMARY KEY, receipt TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS shell_history(parent TEXT PRIMARY KEY, pin TEXT NOT NULL UNIQUE, previous TEXT NOT NULL, published INTEGER NOT NULL) WITHOUT ROWID'
];

export function shellJournal(storage,verifyActive,fence,clock=Date.now) {
  const sql=storage.sql;
  for(const ddl of journalSchema)sql.exec(ddl);
  const first=(query,...args)=>sql.exec(query,...args).toArray()[0];
  function current(){
    const row=first('SELECT pin,receipt FROM shell_live WHERE slot=1');
    if(!row||shellIdentity(JSON.parse(row.receipt))!==row.pin)throw Error('No verified live pointer');
    return row;
  }
  const keyFor=pin=>'renew/'+pin;
  const stage=pin=>first('SELECT receipt FROM shell_stage WHERE parent=?',pin)?.receipt;
  return {
    committed(parent,pin){
      return current().pin===pin &&
        !!first('SELECT 1 FROM shell_history WHERE parent=? AND pin=?',parent,pin);
    },
    async readVerifiedActive(){
      const row=current();
      if(await verifyActive(JSON.parse(row.receipt))!==true||current().pin!==row.pin)
        throw Error('Stale publication authority');
      return JSON.parse(row.receipt);
    },
    readCheckpoint(key){
      const {pin}=current();
      if(key!==keyFor(pin))throw Error('Superseded checkpoint');
      const data=stage(pin);
      return data && JSON.parse(data);
    },
    putCheckpointIfAbsent(key,candidate){
      storage.transactionSync(()=>{
        const {pin,receipt}=current();
        if(key!==keyFor(pin))throw Error('Superseded checkpoint');
        requireShellOverlap(JSON.parse(receipt),candidate,clock());
        sql.exec('INSERT INTO shell_stage VALUES(?,?) ON CONFLICT(parent) DO NOTHING',pin,JSON.stringify(candidate));
      });
    },
    compareAndPublish({previous,target,deadline,next,receipts,parts}){
      const queries=verifyQueryPair(parts,receipts,next.source);
      if(queries!==next.queries||target!==shellIdentity(next))throw Error('Invalid publication pair');
      storage.transactionSync(()=>{
        const {pin,receipt}=current();
        const active=JSON.parse(receipt);
        const staged=JSON.parse(stage(previous)??'null');
        const now=clock();
        if(pin!==previous||!staged||shellIdentity({...staged,queries})!==target||
           !Number.isSafeInteger(now)||requireShellOverlap(active,next,now)!==deadline||
           parts.search.value.generation!==active.source.generation||
           parts.search.value.expires!==next.catalogue.expires||
           fence(previous,target,deadline)!==true||clock()>=deadline)
          throw Error('Stale publication fence');
        sql.exec('INSERT INTO shell_history VALUES(?,?,?,?)',previous,target,receipt,now);
        if(!first('UPDATE shell_live SET pin=?,receipt=? WHERE slot=1 AND pin=? RETURNING pin',
          target,JSON.stringify(next),previous))throw Error('Publication conflict');
        sql.exec('DELETE FROM shell_stage WHERE parent=?',previous);
      });
    }
  };
}
