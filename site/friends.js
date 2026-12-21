document.addEventListener("site:invite-info", () => {
  const section = document.getElementById("friends");
  if (!section) return;
  const modal = document.getElementById("bookingModal");
  if (modal && !modal.hidden) document.getElementById("bookingModalClose")?.click();
  section.tabIndex = -1;
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: "center" });
});
