// Keep the deployed config.js intact. No third-party resource until the API responds.
var policyRoot = document.querySelector("[data-slotguard-widget]");
var policyBase = (policyRoot && policyRoot.dataset.apiBase) || "/api";
// Only the bundled site uses this bootstrap. Standalone widget embeds keep their own API.
try {
  var endpoint = new URL(policyBase, location.href);
  var local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) &&
    endpoint.origin === "http://localhost:3000";
  if ((!local && (endpoint.origin !== location.origin || endpoint.protocol !== "https:")) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !["/api", "/api/"].includes(endpoint.pathname)) throw Error();
  policyBase = endpoint.origin + "/api";
} catch (_) {
  policyBase = "";
}
document.querySelectorAll("[data-slotguard-widget]").forEach(function (root) {
  root.dataset.apiBase = policyBase;
});
window.slotGuardPolicy = !policyBase ? Promise.resolve({}) : fetch(policyBase + "/browser-policy", {
  cache: "no-store",
  redirect: "error",
  credentials: "omit",
})
  .then(function (res) {
    return res.ok ? res.json() : {};
  })
  .then(function (p) {
    return { analytics: p.analytics === true, maps: p.maps === true, captcha: p.captcha === true };
  })
  .catch(function () {
    return {};
  });
