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
    open.textContent = "Получить мой код";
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
  form.onsubmit = async (e) => {
    e.preventDefault();
    const ticket = key.value.trim().toUpperCase();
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
        body: { ticket },
      });
      if (current !== epoch) return;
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
  };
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
