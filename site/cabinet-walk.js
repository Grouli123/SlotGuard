// The short, silent hero loop and the documentary gallery video are independent.
(function () {
  "use strict";
  const video = document.getElementById("cabinetWalk");
  const button = document.getElementById("cabinetToggle");
  if (!video || !button || !video.canPlayType("video/mp4")) return;

  const label = button.querySelector("span");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const connection = navigator.connection;
  let visible = !("IntersectionObserver" in window);
  let requested = null;
  let failed = false;

  function updateButton() {
    button.classList.toggle("is-playing", !video.paused);
    label.textContent = video.paused ? "Смотреть прогулку" : "Пауза";
    button.setAttribute("aria-label", video.paused ? "Смотреть видеопрогулку по кабинету" : "Приостановить видеопрогулку");
  }
  function sync() {
    const allow = requested === null ? !(motion.matches || connection?.saveData) : requested;
    if (failed || !allow || !visible || document.hidden) {
      video.pause();
      return;
    }
    if (!video.hasAttribute("src")) video.src = video.dataset.src;
    video.muted = true;
    if (video.paused) video.play().catch(updateButton);
  }
  video.addEventListener("playing", function () {
    video.classList.add("is-ready");
    updateButton();
  });
  video.addEventListener("pause", updateButton);
  video.addEventListener("error", function () {
    failed = true;
    button.hidden = true;
    video.classList.remove("is-ready");
  });
  button.addEventListener("click", function () {
    requested = video.paused;
    visible = true;
    sync();
  });
  document.addEventListener("visibilitychange", sync);
  function preferencesChanged() {
    if (requested !== false) requested = null;
    sync();
  }
  motion.addEventListener?.("change", preferencesChanged);
  connection?.addEventListener?.("change", preferencesChanged);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      sync();
    }).observe(video);
  }
  updateButton();
  button.hidden = false;
  sync();
})();
