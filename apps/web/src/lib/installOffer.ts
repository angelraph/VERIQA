/// The browser offers installation once, often before the page has finished
/// loading. This runs in the page head so the offer is never missed.
export const CATCH_INSTALL_OFFER = `window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__verigaInstall=e;window.dispatchEvent(new Event("veriga-install"))});window.addEventListener("appinstalled",function(){window.__verigaInstall=null;window.dispatchEvent(new Event("veriga-install"))});`;
