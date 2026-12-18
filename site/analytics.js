// Яндекс Метрика — только после согласия посетителя на cookie (152-ФЗ; см. раздел 6 Политики).
// Номер счётчика — METRIKA_ID в config.js. Пока он пустой, здесь ничего не происходит:
// нет ни счётчика, ни плашки про cookie.
//
// Цели (создайте их в интерфейсе Метрики: тип «JavaScript-событие», идентификатор — как ниже):
//   booking_open     — открыто окно записи
//   booking_sent     — заявка отправлена
//   course_booking   — заявка именно на курс 5/10 сеансов
//   phone_click      — нажали на номер телефона
//   route_click      — «Построить маршрут» / «Открыть в Яндекс Картах»
//   map_open         — нажали «Показать на карте»
window.slotGuardPolicy.then(function (policy) {
  "use strict";


  var cfg = window.SITE_CONFIG || {};
  var COUNTER_ID = Number(cfg.metrikaId) || 0;
  var STORAGE_KEY = "lavie-cookie-consent-v1"; // "accepted" | "declined"
  var loaded = false;

  function readConsent() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
  }

  function saveConsent(value) {
    try {
      localStorage.setItem(STORAGE_KEY, value);
      localStorage.setItem(STORAGE_KEY+"-at",new Date().toISOString());
    } catch (e) { /* приватный режим — спросим снова */ }
  }

  // Официальный загрузчик Метрики, без inline-скрипта (CSP запрещает inline)
  function loadMetrika() {
    if (loaded || !COUNTER_ID || !policy.analytics || location.search || location.hash ||
        !["/","/index.html"].includes(location.pathname) || document.referrer || readConsent()!=="accepted") return;
    loaded = true;
    window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); };
    window.ym.l = Date.now();
    var script = document.createElement("script");
    script.async = true;
    script.src = "https://mc.yandex.ru/metrika/tag.js";
    document.head.appendChild(script);
    window.ym(COUNTER_ID, "init", {
      clickmap: false,
      trackLinks: false,
      accurateTrackBounce: false,
      // Вебвизор выключен намеренно: он записывает ввод в форму записи (имя, телефон).
      webvisor: false,
    });
  }

  /** Отправить цель. Без согласия или без счётчика — ничего не делает. */
  function goal(name, params) {
    if (!loaded || !window.ym || readConsent()!=="accepted" || location.search || location.hash ||
        !["booking_open","booking_sent","course_booking","phone_click","route_click","map_open"].includes(name)) return;
    window.ym(COUNTER_ID, "reachGoal", name);
  }
  window.siteGoal = goal;

  // ---------- Плашка согласия ----------
  function showBanner() {
    if (document.getElementById("cookieBanner")) return;
    var banner = document.createElement("div");
    banner.className = "cookie-banner";
    banner.id = "cookieBanner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Согласие на использование cookie");
    banner.innerHTML =
      '<p>Мы используем cookie и сервис Яндекс Метрика, чтобы понимать, как посетители пользуются сайтом, и делать его удобнее. ' +
      'Подробнее — в <a href="privacy.html#cookies">Политике обработки персональных данных</a>.</p>' +
      '<div class="cookie-banner-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" data-consent="accepted">Принять</button>' +
      '<button type="button" class="btn btn-primary btn-sm" data-consent="declined">Отклонить</button>' +
      "</div>";
    banner.addEventListener("click", function (e) {
      var value = e.target && e.target.getAttribute && e.target.getAttribute("data-consent");
      if (value!=="accepted" && value!=="declined") return;
      var wasLoaded = loaded;
      saveConsent(value);
      banner.remove();
      if (value === "accepted") loadMetrika();
      // Отказ после согласия: счётчик уже работает на странице — перезагрузка его выключит
      else {
        purge();
        if (wasLoaded) location.reload();
      }
    });
    document.body.insertBefore(banner,document.querySelector("main"));
    if (readConsent()) banner.scrollIntoView({block:"center"});
  }

  function purge(){
    loaded=false;
    document.cookie.split(";").forEach(function(pair){
      var name=pair.trim().split("=")[0];
      if(/^_ym_[a-z0-9_]+$/i.test(name))
        ["","; Domain="+location.hostname,"; Domain=lavie-massage.ru"].forEach(function(domain){
          document.cookie=name+"=; Max-Age=0; Path=/"+domain;
        });
    });
    try { Object.keys(localStorage).filter(function(k){return /^_ym/.test(k)}).forEach(function(k){localStorage.removeItem(k)}); } catch(e){}
  }
  if (!policy.analytics || !Number.isSafeInteger(COUNTER_ID) || COUNTER_ID<=0) {purge();return;}
  window.addEventListener("storage",function(e){
    if(e.key===STORAGE_KEY && e.newValue!=="accepted"){purge(); location.reload();}
  });

  if (readConsent() === "accepted") loadMetrika();
  else if (readConsent() !== "declined") showBanner();

  // Ссылка «Настройки cookie» в футере — передумать в любой момент
  document.querySelectorAll("[data-cookie-settings]").forEach(function (link) {
    link.hidden = false;
    link.addEventListener("click", function (e) {
      e.preventDefault();
      showBanner();
    });
  });

  // ---------- Цели ----------
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest("a, button") : null;
    if (!el) return;
    var href = el.getAttribute("href") || "";
    if (href.indexOf("tel:") === 0) goal("phone_click");
    else if (href.indexOf("yandex.ru/maps") !== -1) goal("route_click");
    else if (el.id === "mapLoadBtn") goal("map_open");
  });

  // Окно записи и отправка заявки — события виджета/сайта, без зависимости от их разметки
  document.addEventListener("site:booking-open", function () { goal("booking_open"); });
  document.addEventListener("slotguard:booked", function (e) {
    var d = e.detail || {};
    var params = {};
    goal("booking_sent", params);
    if (d.courseSessions > 1) goal("course_booking", params);
  });
});
