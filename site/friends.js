(function () {
  const $ = (id) => document.getElementById(id);
  const open = $("getInvite"),
    panel = $("invitePanel"),
    form = $("inviteForm"),
    result = $("myInvitation"),
    key = $("accessKey"),
    note = $("inviteNote");
  let timer,
    epoch = 0;
  function clear() {
    ++epoch;
    clearTimeout(timer);
    result.hidden = true;
    form.hidden = false;
    key.value =
      note.textContent =
      $("myCode").textContent =
      $("myLink").textContent =
      $("bonusGrid").textContent =
        "";
  }
  function close() {
    clear();
    panel.hidden = true;
    open.textContent = "Показать мой код и бонусы";
    open.setAttribute("aria-expanded", "false");
  }
  window.addEventListener("pagehide", close);
  open.onclick = () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    open.setAttribute("aria-expanded", "true");
    open.textContent = "Закрыть";
    key.focus();
    document.dispatchEvent(new Event("site:friends"));
  };
  const dialog = $("inviteChoice"),
    accept = $("inviteAccept"),
    decide = $("decideInvite"),
    choice = $("inviteDecision");
  let leaving = false;
  function showChoice(exit) {
    close();
    leaving = exit;
    choice.reset();
    accept.checked = false;
    $("inviteJoinInfo").hidden = exit;
    $("inviteExitInfo").hidden = !exit;
    $("inviteTitle").textContent = exit
      ? "Выход из программы приглашений"
      : "Участие в программе приглашений";
    decide.textContent = exit ? "Подтверждаю выход" : "Получить мой код";
    $("cancelInvite").textContent = exit ? "Остаться" : "Отказаться";
    decide.disabled = !exit;
    dialog.showModal();
  }
  accept.onchange = () => (decide.disabled = !accept.checked);
  $("joinInvite").onclick = () => showChoice(false);
  $("leaveInvite").onclick = () => showChoice(true);
  document.addEventListener("site:join-invites", () => {
    if (!$("bookingModal").hidden) $("bookingModalClose").click();
    showChoice(false);
  });
  $("cancelInvite").onclick = () => dialog.close();
  dialog.onclose = () => {
    choice.reset();
    accept.checked = false;
    decide.disabled = true;
  };
  window.addEventListener("pagehide", () => dialog.close());
  choice.onsubmit = (e) => {
    e.preventDefault();
    if (!leaving && !accept.checked) return;
    const ticket = $("decisionKey").value.trim().toUpperCase();
    const action = leaving
      ? { action: "leave", confirmed: true }
      : { action: "join", accepted: true, version: "referral-consent-1" };
    decide.disabled = true;
    dialog.close();
    panel.hidden = false;
    open.setAttribute("aria-expanded", "true");
    open.textContent = "Закрыть";
    $("friends").scrollIntoView();
    void redeem(ticket, action);
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    void redeem(key.value.trim().toUpperCase(), {});
  };
  async function redeem(ticket, action) {
    clear();
    const current = epoch;
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const api = document.querySelector("[data-slotguard-widget]").sgWidget;
      if (!policyBase || !/^[A-F0-9]{24}$/.test(ticket)) throw Error();
      const csrf = await api.api("/csrf-token");
      if (current !== epoch) return;
      const data = await api.api("/invitation", {
        method: "POST",
        headers: { "X-Csrf-Token": csrf.csrf_token },
        body: { ticket, ...action },
      });
      if (current !== epoch) return;
      if (data.withdrawn) {
        note.textContent =
          "Участие прекращено или уже не активно. Запись сохранена.";
        return;
      }
      if (data.code === null) {
        note.textContent =
          "Активного участия нет. Для получения своего кода выберите отдельное согласие и получите новый ключ.";
        return;
      }
      if (!/^LAVI-[A-F0-9]{16}$/.test(data.code)) throw Error();
      $("myCode").textContent = data.code;
      $("myLink").textContent = "https://lavie-massage.ru/#invite=" + data.code;
      for (const [k, label] of [
        ["available", "Доступно"],
        ["pending", "Ждут визита"],
        ["granted", "Начислено"],
        ["used", "Использовано"],
      ]) {
        const row = document.createElement("div"),
          title = document.createElement("dt"),
          value = document.createElement("dd");
        title.textContent = label;
        value.textContent = data[k];
        row.append(title, value);
        $("bonusGrid").append(row);
      }
      note.textContent = data.invitationPending
        ? "Приглашение для вашего первого визита принято. Скидки не складываются."
        : "Нет ожидающего приглашения на ваш первый визит.";
      form.hidden = true;
      result.hidden = false;
      timer = setTimeout(close, 300000);
    } catch {
      if (current === epoch)
        note.textContent =
          "Ключ не принят. Проверьте ввод или получите новый ключ у мастера.";
    } finally {
      button.disabled = false;
    }
  }
  async function send(share) {
    const code = $("myCode").textContent;
    if (!code) return;
    const text =
      "Приглашаю в студию массажа «Ла Ви»! Скидка 15% на первый визит по коду " +
      code +
      " по условиям программы.";
    const url = $("myLink").textContent;
    try {
      let sent = false;
      if (share && navigator.share) {
        try {
          await navigator.share({ text, url });
          sent = true;
        } catch (err) {
          if (err.name === "AbortError") return;
        }
      }
      if (!sent)
        await navigator.clipboard.writeText(share ? text + "\n" + url : code);
      note.textContent = sent
        ? "Приглашение передано."
        : share
          ? "Приглашение скопировано."
          : "Код скопирован.";
      document.dispatchEvent(new Event("site:shared"));
    } catch {
      note.textContent = "Выделите и скопируйте код или ссылку вручную.";
    }
  }
  $("copyCode").onclick = () => send(false);
  $("shareCode").onclick = () => send(true);
})();
