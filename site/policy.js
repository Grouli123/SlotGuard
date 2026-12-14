// Keep the deployed config.js intact. No third-party resource until the API responds.
var policyRoot = document.querySelector("[data-slotguard-widget]");
var policyBase = (policyRoot && policyRoot.dataset.apiBase) || "/api";
window.slotGuardPolicy = fetch(policyBase + "/browser-policy", {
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
