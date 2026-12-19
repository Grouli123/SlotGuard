// No DOM, storage or form access to the parent. Only literal event names cross the boundary.
if (
  location.origin === "https://lavie-massage.ru" &&
  parent !== window &&
  self.origin === "null" &&
  !location.search &&
  !location.hash
) {
  let counter = 0;
  window.addEventListener("message", (e) => {
    if (e.source !== parent || e.origin !== location.origin) return;
    const d = e.data;
    if (counter) {
      if (
        [
          "booking_open","price_view","contact_click","telegram_click",
          "booking_start",
          "service_selected",
          "slot_selected",
          "booking_success",
          "max_click",
          "vk_click",
          "phone_click",
          "video_view",
          "referral_view",
          "referral_share",
        ].includes(d)
      )
        window.ym(counter, "reachGoal", d);
      return;
    }
    if (!Number.isSafeInteger(d?.id) || d.id < 1) return;
    counter = d.id;
    const params = new URLSearchParams(d.tags),
      url = new URL("/", location.origin);
    for (const [key, allowed] of [
      ["utm_source", ["yandex", "vk", "max", "google"]],
      ["utm_medium", ["cpc", "organic", "social", "referral"]],
      ["utm_campaign", ["studio", "spring", "summer", "autumn", "winter"]],
    ]) {
      const value = params.get(key);
      if (allowed.includes(value)) url.searchParams.set(key, value);
    }
    const referer = [
      "https://yandex.ru/",
      "https://www.google.com/",
      "https://google.ru/",
      "https://vk.com/",
      "https://max.ru/",
    ].includes(d.referer)
      ? d.referer
      : "";
    window.ym = function () {
      (window.ym.a = window.ym.a || []).push(arguments);
    };
    window.ym.l = Date.now();
    window.ym(counter, "init", {
      defer: true,
      clickmap: false,
      trackLinks: false,
      trackHash: false,
      accurateTrackBounce: false,
      webvisor: false,
      ecommerce: false,
      sendTitle: false,
      triggerEvent: false,
    });
    window.ym(counter, "hit", url.href, { referer, title: "Ла Ви" });
    const script = document.createElement("script");
    script.src = "https://mc.yandex.ru/metrika/tag.js?id=" + counter;
    script.async = true;
    document.head.append(script);
  });
  parent.postMessage("metric-ready", location.origin);
}
