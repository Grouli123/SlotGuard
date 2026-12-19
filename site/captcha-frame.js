// Opaque origin. Do not initialize on a direct page view.
if (
  parent !== window &&
  self.origin === "null" &&
  !location.search &&
  !location.hash
) {
  const send = (data) => parent.postMessage(data, location.origin);
  window.addEventListener("message", function init(e) {
    if (
      e.source !== parent ||
      e.origin !== location.origin ||
      typeof e.data?.sitekey !== "string"
    )
      return;
    window.removeEventListener("message", init);
    const script = document.createElement("script");
    script.src = "https://smartcaptcha.yandexcloud.net/captcha.js";
    script.onerror = () => send("failed");
    script.onload = () => {
      try {
        const id = window.smartCaptcha.render("captcha", {
          sitekey: e.data.sitekey,
          hl: "ru",
          callback: (token) => send({ token }),
        });
        const subscribe = (event, fn) =>
          window.smartCaptcha.subscribe(id, event, fn);
        subscribe("challenge-visible", () => send("challenge"));
        subscribe("challenge-hidden", () => send("compact"));
        subscribe("token-expired", () => send({ token: "" }));
      } catch {
        send("failed");
      }
    };
    document.head.append(script);
  });
  send("ready");
}
