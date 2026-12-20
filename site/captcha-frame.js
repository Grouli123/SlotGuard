// Served only from a static, cookie-free origin. Never initialise on the booking origin.
(() => {
  const studio = "https://lavie-massage.ru";
  if (
    self.origin !== "https://captcha.lavie-massage.ru" ||
    parent === window ||
    location.search ||
    location.hash
  )
    return;
  const send = (data) => parent.postMessage(data, studio);
  window.addEventListener("message", function init(e) {
    if (
      e.source !== parent ||
      e.origin !== studio ||
      typeof e.data?.sitekey !== "string" ||
      !e.data.sitekey.startsWith("ysc1_")
    )
      return;
    window.removeEventListener("message", init);
    const script = document.createElement("script");
    script.src =
      "https://smartcaptcha.cloud.yandex.ru/captcha.js?render=onload&onload=initCaptcha";
    script.onerror = () => send("failed");
    window.initCaptcha = () => {
      delete window.initCaptcha;
      try {
        const api = window.smartCaptcha;
        const id = api.render("captcha", {
          sitekey: e.data.sitekey,
          hl: "ru",
          callback: (token) => send({ token }),
        });
        for (const event of [
          "network-error",
          "javascript-error",
          "token-expired",
          "challenge-visible",
          "challenge-hidden",
        ]) {
          api.subscribe(id, event, () => send(event));
        }
        const box = document.getElementById("captcha");
        if (window.ResizeObserver)
          new ResizeObserver(() =>
            send({ height: Math.ceil(box.getBoundingClientRect().height) }),
          ).observe(box);
        send("loaded");
        window.addEventListener("pagehide", () => api.destroy(id), {
          once: true,
        });
      } catch {
        send("failed");
      }
    };
    document.head.append(script);
  });
  send("ready");
})();
