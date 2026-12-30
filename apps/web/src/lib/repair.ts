declare global {
  interface Window {
    __verigaRepair?: (err: unknown) => boolean;
  }
}

/// Right after an update, a phone can hold some files from the old version and
/// some from the new one, and the page breaks. This clears the saved copies and
/// opens the page again, at most once in ten minutes.
///
/// On a weak network a single file can get lost. The page then looks right but its
/// buttons are dead, and the browser says nothing for two minutes. So it
/// opens again, up to three times, keeping what already arrived, so each try has less
/// to download. The last try clears the saved copies. It runs before everything
/// else, so it works even when the app itself can't start. Only saved pages and
/// files are cleared: the shop key and waiting sales live in localStorage. If the
/// page still can't work after that, it says so and offers to try again.
export const REPAIR_MIXED_FILES = `(function(){
var K="veriga.repaired",going=false;
var MIXED=/^(TypeError: )?[\\w$]+\\[[\\w$]+\\] is not a function|reading 'call'/;
var LOST=/ChunkLoadError|Loading (CSS )?chunk [^ ]+ failed/,L="veriga.lost";
function repair(err){
  if(going)return true;
  var m=String(err&&err.message||err||"");
  var lost=!!(err&&err.name==="ChunkLoadError")||LOST.test(m),n=0;
  if(!lost&&!MIXED.test(m))return false;
  if(navigator.onLine===false)return false;
  try{
    if(lost){
      var seen=(sessionStorage.getItem(L)||"0:0").split(":");
      n=Date.now()-Number(seen[1])<120000?Number(seen[0]):0;
      if(n>=3)return false;
      sessionStorage.setItem(L,(n+1)+":"+Date.now());
    }else if(Date.now()-Number(sessionStorage.getItem(K)||0)<600000)return false;
    else sessionStorage.setItem(K,String(Date.now()));
  }catch(e){return false}
  going=true;
  var open=function(){location.reload()};
  if(lost&&n<2){setTimeout(open,700*(n+1));return true}
  var clear=window.caches?caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n)}))}):Promise.resolve();
  Promise.race([clear,new Promise(function(r){setTimeout(r,2000)})]).then(open,open);
  return true;
}
function blank(dead){
  var full=document.body&&document.body.innerText.trim();
  if(going||document.getElementById("veriga-stuck")||full&&!dead)return;
  var b=document.body||document.documentElement.appendChild(document.createElement("body"));
  var d=document.createElement("div");
  d.id="veriga-stuck";
  d.style.cssText=full?"position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;padding:20px;border-radius:20px;background:#fff;box-shadow:0 10px 40px rgba(11,11,31,.3);font-family:system-ui,sans-serif;text-align:center;color:#17132b":"font-family:system-ui,sans-serif;text-align:center;padding:30vh 24px 0;color:#17132b";
  d.innerHTML='<h1 style="font-size:'+(full?18:24)+'px;font-weight:700">'+(full?"Your network is weak":"Veriga could not open")+'</h1><p style="margin:'+(full?"6px 0 14px":"12px 0 24px")+'">Your saved sales are safe. Check your network, then try again.</p><button style="border:0;border-radius:999px;padding:14px 24px;background:#17132b;color:#fff;font-size:16px;font-weight:600">Try again</button>';
  d.querySelector("button").onclick=function(){location.reload()};
  b.appendChild(d);
}
function broke(err,dead){if(!repair(err))setTimeout(function(){blank(dead)},dead?500:3000)}
window.__verigaRepair=repair;
addEventListener("error",function(e){
  var el=e.target,u=el&&(el.tagName==="SCRIPT"?el.src:el.rel==="stylesheet"?el.href:"");
  if(u&&u.indexOf("/_next/static/")>0)broke({name:"ChunkLoadError"},true);
},true);
addEventListener("error",function(e){broke(e.error||String(e.message||"").replace(/^Uncaught /,""))});
addEventListener("unhandledrejection",function(e){broke(e.reason)});
})()`;

/// True when the page is about to open again by itself.
export const repairing = (err: unknown): boolean => typeof window !== "undefined" && !!window.__verigaRepair?.(err);
