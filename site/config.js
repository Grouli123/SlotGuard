// Настройки подключения сайта к API записи. Меняйте только этот файл при переезде на боевой домен.
// - локально (localhost) сайт ходит на API по адресу http://localhost:3000/api;
// - на боевом домене по умолчанию используется тот же домен: <домен>/api (обратный прокси на бэкенд).
//   Если API живёт на отдельном адресе — впишите его в API_BASE_PROD.
(function () {
  var API_BASE_PROD = "/api";
  var API_KEY = "site-dev-key"; // публичный ключ сайта; на проде замените на боевой ключ
  // Ключ клиента Яндекс SmartCaptcha (консоль Yandex Cloud → SmartCaptcha → капча → «Ключ клиента»).
  // Пусто — капча не показывается (только для разработки; на боевом сайте обязательно задать).
  var CAPTCHA_SITE_KEY = "";
  // Номер счётчика Яндекс Метрики (metrika.yandex.ru → счётчик → «Номер счётчика», только цифры).
  // Пусто — Метрика и плашка про cookie не подключаются. Счётчик включается только после
  // согласия посетителя (см. analytics.js).
  var METRIKA_ID = "115210334";
  window.SITE_CONFIG = { metrikaId: METRIKA_ID };
  var host = location.hostname;
  var isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  var widget = document.querySelector("[data-slotguard-widget]");
  if (!widget) return;
  widget.dataset.apiBase = isLocal ? "http://localhost:3000/api" : API_BASE_PROD;
  widget.dataset.apiKey = API_KEY;
  if (CAPTCHA_SITE_KEY) widget.dataset.captchaSitekey = CAPTCHA_SITE_KEY;
})();
