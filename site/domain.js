// Pages also serves installed feed readers and embedded cards. Move only
// top-level web pages, before language selection or a download can run.
if (location.hostname === "anvil.neorgon.com" && window.top === window.self) {
  window.anvilMoving = true;
  location.replace("https://anvil.neorgon.org" + location.pathname + location.search + location.hash);
}
