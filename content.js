// Tells the portal this extension is installed, so it can hide its "Get extension" buttons.
// Runs only on the portal; reads and sends nothing.
document.documentElement.setAttribute("data-cloudstine-extension", chrome.runtime.getManifest().version);
window.dispatchEvent(new Event("cloudstine-extension"));
