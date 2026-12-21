// Only a sandboxed child may load the vendor tag. Consent is local to this counter.
window.slotGuardPolicy.then(function (policy) {
  "use strict";
  const COUNTER_ID = Number(window.SITE_CONFIG?.metrikaId);
  const STORAGE_KEY = "lavie-cookie-consent-v2-" + COUNTER_ID;
  let frame = null,
    ready = false,
    blocked = false;
  const queue = new Set(),
    sent = new Set();
  function readConsent() {
    try {
      return blocked ? "declined" : localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }
  function saveConsent(value) {
    blocked = value !== "accepted";
    try {
      localStorage.setItem(STORAGE_KEY, value);
      localStorage.setItem(STORAGE_KEY + "-at", new Date().toISOString());
    } catch {
      blocked = true;
    }
  }
  function loadMetrika() {
    if (frame || readConsent() !== "accepted" || !allowed || location.search)
      return;
    frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Статистика посещений";
    frame.referrerPolicy = "no-referrer";
    frame.sandbox = "allow-scripts";
    frame.src = "/measure.html";
    document.body.append(frame);
  }
  function goal(name) {
    if (!frame || readConsent() !== "accepted" || sent.has(name)) return;
    if (!ready) {
      queue.add(name);
      return;
    }
    frame.contentWindow.postMessage(name, "*");
    sent.add(name);
  }
  window.addEventListener("message", (e) => {
    if (
      !frame ||
      ready ||
      e.source !== frame.contentWindow ||
      e.origin !== "null" ||
      e.data !== "metric-ready" ||
      readConsent() !== "accepted"
    )
      return;
    ready = true;
    frame.contentWindow.postMessage(
      { id: COUNTER_ID, ...window.lavieSource },
      "*",
    );
    queue.forEach(goal);
    queue.clear();
  });
  function showBanner() {
    if (document.getElementById("cookieBanner")) return;
    var banner = document.createElement("div");
    banner.className = "cookie-banner";
    banner.id = "cookieBanner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Согласие на использование cookie");
    banner.innerHTML =
      "<p>Разрешить аналитику Яндекс Метрики? После согласия Яндекс получит IP, данные браузера и обезличенные названия действий. Отказ не влияет на запись. " +
      'Подробнее — в <a href="cookies.html">описании cookie</a>.</p>' +
      '<div class="cookie-banner-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" data-consent="accepted">Принять</button>' +
      '<button type="button" class="btn btn-primary btn-sm" data-consent="declined">Отклонить</button>' +
      "</div>";
    banner.addEventListener("click", function (e) {
      var value =
        e.target &&
        e.target.getAttribute &&
        e.target.getAttribute("data-consent");
      if (value !== "accepted" && value !== "declined") return;

      saveConsent(value);
      banner.remove();
      if (value === "accepted") loadMetrika();
      else purge();
    });
    document.body.insertBefore(banner, document.querySelector("main"));
    if (readConsent()) banner.scrollIntoView({ block: "center" });
  }

  function purge() {
    frame?.remove();
    frame = null;
    ready = false;
    queue.clear();
    document.cookie.split(";").forEach(function (pair) {
      var name = pair.trim().split("=")[0];
      if (/^_ym_[a-z0-9_]+$/i.test(name))
        [
          "",
          "; Domain=" + location.hostname,
          "; Domain=lavie-massage.ru",
        ].forEach(function (domain) {
          document.cookie = name + "=; Max-Age=0; Path=/" + domain;
        });
    });
    try {
      Object.keys(localStorage)
        .filter(function (k) {
          return /^_ym/.test(k);
        })
        .forEach(function (k) {
          localStorage.removeItem(k);
        });
    } catch (e) {}
  }

  const allowed =
    location.origin === "https://lavie-massage.ru" &&
    policy.analytics === true &&
    Number.isSafeInteger(COUNTER_ID) &&
    COUNTER_ID > 0 &&
    ["/", "/index.html"].includes(location.pathname);
  if (!allowed) {
    purge();
    return;
  }
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      blocked = false;
      if (readConsent() !== "accepted") purge();
      else loadMetrika();
    }
  });
  window.addEventListener("pagehide", purge);
  window.addEventListener("pageshow", loadMetrika);
  if (readConsent() === "accepted") loadMetrika();
  else if (readConsent() !== "declined") showBanner();
  document.querySelectorAll("[data-cookie-settings]").forEach((link) => {
    link.hidden = false;
    link.addEventListener("click", (e) => {
      e.preventDefault();
      showBanner();
    });
  });
  if("IntersectionObserver" in window){
    const observer=new IntersectionObserver(entries=>{
      for(const row of entries){
        if(!row.isIntersecting)continue;
        if(row.target.id==="servicesGrid"&&row.target.childElementCount)goal("price_view");
        if(row.target.id==="friends")goal("referral_view");
        if(row.target.matches("[data-slotguard-widget]"))goal("booking_open");
      }
    });
    document.querySelectorAll("#friends,#servicesGrid,[data-slotguard-widget]").forEach(el=>observer.observe(el));
  }
  function start() {
    if (sent.has("booking_success"))
      for (const name of [
        "booking_start",
        "service_selected",
        "slot_selected",
        "booking_success",
      ])
        sent.delete(name);
    goal("booking_open");
    goal("booking_start");
  }
  document.addEventListener("site:booking-open", ()=>goal("booking_open"));
  document.addEventListener("site:service", () => {
    start();
    goal("service_selected");
  });
  document.addEventListener("site:slot", () => {
    start();
    goal("service_selected");
    goal("slot_selected");
  });
  document.addEventListener("slotguard:booked", () => goal("booking_success"));
  document.addEventListener("site:friends", () => goal("referral_view"));
  document.addEventListener("site:shared", () => goal("referral_share"));
  document
    .querySelectorAll("video")
    .forEach((v) => v.addEventListener("playing", () => goal("video_view")));
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a) return;
    if (a.hash==="#contact" || a.protocol==="tel:" || a.protocol==="mailto:") goal("contact_click");
    if (a.protocol==="tg:")goal("telegram_click");
    if (a.protocol === "tel:") goal("phone_click");
    if (a.protocol !== "https:") return;
    if (["t.me","telegram.me"].includes(a.hostname))goal("telegram_click");
    if (["max.ru", "www.max.ru", "web.max.ru"].includes(a.hostname)) goal("max_click");
    if (["vk.com", "vk.ru", "vk.me", "www.vk.com"].includes(a.hostname))
      goal("vk_click");
    if (a.hash === "#booking") goal("booking_open");
  });
});
