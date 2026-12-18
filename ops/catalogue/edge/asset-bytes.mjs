// Native Worker assets may arrive as a stream without Content-Length.
// Never allocate from response metadata. Callers authenticate the exact
// bytes against the signed digest before returning or parsing them.
export async function readAssetBytes(response,size){
  if(!Number.isSafeInteger(size)||size<1||response.status!==200||response.headers.has('set-cookie')||
     (response.headers.has('content-length')&&response.headers.get('content-length')!==String(size))){
    await response.body?.cancel();
    return null;
  }
  if(!response.body)return null;
  const body=new Uint8Array(size);
  const reader=response.body.getReader();
  let used=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.length>size-used){await reader.cancel();return null}
      body.set(value,used);
      used+=value.length;
    }
  }finally{reader.releaseLock()}
  return used===size?body:null;
}
