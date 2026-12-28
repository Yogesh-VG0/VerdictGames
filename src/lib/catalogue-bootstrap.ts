// Install in the document head. Chrome can restore history while the initial
// client chunks are still loading. Keep only a pending bit, never a URL,
// generation or approval. The hydrated guard performs the live check.
export const catalogueBootstrap = `(()=>{
  const root=document.documentElement;
  let pending=false;
  const cover=()=>{pending=true;root.hidden=true};
  const persisted=e=>{if(e.persisted)cover()};
  window.addEventListener('popstate',cover,{capture:true});
  window.addEventListener('pagehide',persisted);
  window.addEventListener('pageshow',persisted);
  window.__vgHistoryReady=verify=>{
    window.removeEventListener('popstate',cover,{capture:true});
    window.removeEventListener('pagehide',persisted);
    window.removeEventListener('pageshow',persisted);
    delete window.__vgHistoryReady;
    if(pending){verify();root.hidden=false}
  };
})()`;
