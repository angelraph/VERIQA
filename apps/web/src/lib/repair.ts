declare global {
  interface Window {
    __verigaRepair?: (err: unknown) => boolean;
  }
}

/// Right after an update, a phone can hold some files from the old version and
/// some from the new one, and the page breaks. This clears the saved copies and
/// opens the page again, at most once in ten minutes. It runs before everything
/// else, so it works even when the app itself can't start. Only saved pages and
/// files are cleared: the shop key and waiting sales live in localStorage. If the
/// screen is still empty after that, it says so instead of staying blank.
export const REPAIR_MIXED_FILES = `(function(){
var K="veriga.repaired",going=false;
var MIXED=/^(TypeError: )?[\\w$]+\\[[\\w$]+\\] is not a function|reading 'call'|ChunkLoadError|Loading (CSS )?chunk [^ ]+ failed/;
function repair(err){
  if(going)return true;
  var m=String(err&&err.message||err||"");
  if(!(err&&err.name==="ChunkLoadError")&&!MIXED.test(m))return false;
  if(navigator.onLine===false)return false;
  try{
    if(Date.now()-Number(sessionStorage.getItem(K)||0)<600000)return false;
    sessionStorage.setItem(K,String(Date.now()));
  }catch(e){return false}
  going=true;
  var open=function(){location.reload()};
  var clear=window.caches?caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n)}))}):Promise.resolve();
  Promise.race([clear,new Promise(function(r){setTimeout(r,2000)})]).then(open,open);
  return true;
}
function blank(){
  if(going||document.body&&document.body.innerText.trim())return;
  var b=document.body||document.documentElement.appendChild(document.createElement("body"));
  var d=document.createElement("div");
  d.style.cssText="font-family:system-ui,sans-serif;text-align:center;padding:30vh 24px 0;color:#17132b";
  d.innerHTML='<h1 style="font-size:24px;font-weight:700">Veriga could not open</h1><p style="margin:12px 0 24px">Your saved sales are safe. Check your network, then try again.</p><button style="border:0;border-radius:999px;padding:14px 24px;background:#17132b;color:#fff;font-size:16px;font-weight:600">Try again</button>';
  d.querySelector("button").onclick=function(){location.reload()};
  b.appendChild(d);
}
function broke(err){if(!repair(err))setTimeout(blank,3000)}
window.__verigaRepair=repair;
addEventListener("error",function(e){broke(e.error||String(e.message||"").replace(/^Uncaught /,""))});
addEventListener("unhandledrejection",function(e){broke(e.reason)});
})()`;

/// True when the page is about to open again by itself.
export const repairing = (err: unknown): boolean => typeof window !== "undefined" && !!window.__verigaRepair?.(err);
