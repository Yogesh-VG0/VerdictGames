import {renewQueryShell, shellIdentity} from './renew-query-shell.mjs';
import {shellRefreshDue} from './stage-shell-refresh.mjs';

// Private publisher only. Bind one SQLite object to one protected publication
// authority. Arm from its verified live pointer, never a caller-supplied time.
// Cloudflare alarm redelivery is at least once. Keep a per-pointer retry
// budget across restarts and do not resubmit an ambiguous activation.
export function renewalClock(options) {
  return publicationAlarm(options, shellIdentity, shellRefreshDue, renewQueryShell);
}

export function publicationAlarm({storage,publisher,alert,clock=Date.now},identity,dueAt,renew) {
  const key='same-source-renewal';
  let running;
  async function schedule(active) {
    const due=dueAt(active);
    if(!Number.isSafeInteger(due)||due<=clock()||!(/^[a-f0-9]{64}$/.test(active.queries)))
      throw Error('Missing safe renewal interval');
    const record={pin:identity(active),due,attempts:0,state:'armed'};
    await storage.transaction(async tx=>{
      await tx.put(key,record);
      await tx.setAlarm(due);
    });
    return record;
  }
  async function stop(record,reason) {
    const incident={...record,state:'blocked',reason};
    await storage.put(key,incident);
    await alert(incident);
    return incident;
  }
  async function retry(attempt){
    const retryAt=clock()+5000*attempt.attempts;
    if(attempt.attempts>=3||retryAt>=attempt.due+60000)return stop(attempt,'retry-window-exhausted');
    await storage.transaction(async tx=>{
      await tx.put(key,{...attempt,retryAt});
      await tx.setAlarm(retryAt);
    });
    return {...attempt,state:'retrying',retryAt};
  }
  async function tick(){
    const record=await storage.get(key);
    if(!record)return {state:'unarmed'};
    if(record.state==='blocked'){
      await alert(record);
      return record;
    }
    if(record.retryAt>clock()){
      await storage.setAlarm(record.retryAt);
      return record;
    }
    let active;
    try{active=await publisher.readVerifiedActive()}catch(error){
      // A recorded target is retried as readback only, even if the old
      // publication window has closed by the time of alarm redelivery.
      if(record.state==='confirming' && error?.code==='SHELL_READ_TEMPORARY')throw error;
      // Only an explicitly transient read before any staging. Re-read the
      // pointer and verify the journal on every attempt, including restarts.
      if(error?.code==='SHELL_READ_TEMPORARY' && clock()>=record.due)
        return retry({...record,attempts:record.attempts+1});
      return stop(record,'authority-unavailable');
    }
    if(record.state==='confirming'){
      if(identity(active)!==record.target || await publisher.committed(record.pin,record.target)!==true)
        return stop(record,'unconfirmed-pointer');
      if(dueAt(active)<=clock())return stop(record,'recovery-too-late');
      return schedule(active);
    }
    if(identity(active)!==record.pin){
      // Recovery from loss of process immediately after atomic publication.
      // Require a journal edge from the armed predecessor to the live pin.
      if(await publisher.committed(record.pin,identity(active))!==true)
        return stop(record,'unrecognized-pointer');
      if(dueAt(active)<=clock())return stop(record,'recovery-too-late');
      return schedule(active);
    }
    if(dueAt(active)!==record.due || clock()>=record.due+60000)
      return stop(record,'overlap-exhausted');
    if(clock()<record.due){
      await storage.setAlarm(record.due);
      return record;
    }
    if(record.attempts>=3)return stop(record,'attempts-exhausted');
    const attempt={...record,attempts:record.attempts+1};
    await storage.put(key,attempt);
    let receipt;
    try{receipt=await renew({publisher,clock,expectedPrevious:record.pin})}
    catch(error){
      // Only an explicitly classified pre-commit transient is retryable.
      if(error?.code!=='SHELL_STAGE_TEMPORARY')return stop(attempt,'publication-unconfirmed');
      return retry(attempt);
    }
    if(receipt.state!=='renewed'||!/^[a-f0-9]{64}$/.test(receipt.target)||receipt.target===record.pin)
      return stop(attempt,'unconfirmed-pointer');
    // Storage or alarm registration failures propagate to the provider.
    // Redelivery must confirm the journal instead of repeating promotion.
    await storage.put(key,{...attempt,state:'confirming',target:receipt.target});
    return tick();
  }
  function exclusive(fn){
    if(!running)running=fn().finally(()=>{running=undefined});
    return running;
  }
  return {
    arm:()=>exclusive(async()=>{
      if(await storage.get(key))throw Error('Renewal already registered');
      return schedule(await publisher.readVerifiedActive());
    }),
    alarm:()=>exclusive(tick)
  };
}
