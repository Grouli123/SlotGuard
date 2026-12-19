// First script in the head. Never persist fragments, free-form campaigns or search terms.
(function () {
  const sources = ["yandex", "vk", "max", "google"];
  const media = ["cpc", "organic", "social", "referral"];
  const campaigns = ["studio", "spring", "summer", "autumn", "winter"];
  const params = new URLSearchParams(location.search);
  const tags = new URLSearchParams();
  for (const [key, allowed] of [
    ["utm_source", sources],
    ["utm_medium", media],
    ["utm_campaign", campaigns],
  ]) {
    const value = params.get(key);
    if (allowed.includes(value) && params.getAll(key).length === 1)
      tags.set(key, value);
  }
  let referer = "";
  try {
    const origin = new URL(document.referrer).origin;
    if (
      [
        "https://yandex.ru",
        "https://www.google.com",
        "https://google.ru",
        "https://vk.com",
        "https://max.ru",
      ].includes(origin)
    )
      referer = origin + "/";
  } catch {}
  window.lavieSource = {
    tags: tags.has("utm_source") ? tags.toString() : "",
    referer,
  };
  function consume() {
    const match = /^#invite=(LAVI-[A-F0-9]{16})$/i.exec(location.hash);
    const safe =
      /^#(booking|top|services|contact|contacts|reviews|friends|subscriptions|about|promos|faq|cabinet)$/.test(
        location.hash,
      );
    if (location.search || (!safe && location.hash)) {
      history.replaceState(
        null,
        "",
        location.pathname + (safe ? location.hash : ""),
      );
    }
    if (!match) return;
    const apply = () => {
      const root = document.querySelector("[data-slotguard-widget]");
      if (!root?.sgWidget) return;
      root.sgWidget.referrerInput.value = match[1].toUpperCase();
      const p = document.createElement("p");
      p.className = "invite-prefill";
      p.textContent =
        "Приглашение добавлено. Выберите время, чтобы проверить или изменить код.";
      root.querySelector(".invite-prefill")?.remove();
      root.prepend(p);
      document.getElementById("booking")?.scrollIntoView();
    };
    if (document.readyState === "loading")
      document.addEventListener(
        "DOMContentLoaded",
        () => queueMicrotask(() => setTimeout(apply, 0)),
        { once: true },
      );
    else apply();
  }
  consume();
  window.addEventListener("hashchange", consume);
})();
