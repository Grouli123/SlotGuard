/**
 * SlotGuard booking widget — vanilla JS, no build step, no dependencies.
 * Embed:
 *   <div data-slotguard-widget
 *        data-api-base="https://api.example.com/api"
 *        data-api-key="site-dev-key"
 *        data-turnstile-sitekey="0x..."      (опционально)
 *        data-privacy-url="/privacy.html"></div>
 *   <link rel="stylesheet" href="slotguard-widget.css">
 *   <script src="slotguard-widget.js"></script>
 */
(function () {
  "use strict";

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key in attrs) {
        if (key === "class") node.className = attrs[key];
        else if (key === "html") node.innerHTML = attrs[key];
        else node.setAttribute(key, attrs[key]);
      }
    }
    (children || []).forEach((c) => c && node.appendChild(c));
    return node;
  }

  function todayISO() {
    // Локальная дата, не toISOString() — та конвертирует в UTC и может сместить дату
    // на день назад в российских часовых поясах (ночью/рано утром).
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatTime(iso) {
    const d = new Date(iso);
    return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  }

  class SlotGuardWidget {
    constructor(root) {
      this.root = root;
      this.apiBase = root.dataset.apiBase;
      this.apiKey = root.dataset.apiKey;
      this.turnstileSiteKey = root.dataset.turnstileSitekey || "";
      this.privacyUrl = root.dataset.privacyUrl || "/privacy.html";

      this.services = [];
      this.slots = [];
      this.selectedSlot = null;
      this.turnstileToken = "";
      this.turnstileWidgetId = null;

      if (!this.apiBase || !this.apiKey) {
        root.textContent = "SlotGuard widget: не задан data-api-base или data-api-key.";
        return;
      }

      this.render();
      this.loadServices();
    }

    api(path, options) {
      options = options || {};
      const headers = Object.assign({ "X-Api-Key": this.apiKey }, options.headers || {});
      if (options.body) headers["Content-Type"] = "application/json";
      return fetch(this.apiBase + path, {
        method: options.method || "GET",
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || "Request failed");
          err.code = data.code;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    }

    render() {
      this.root.classList.add("slotguard-widget");
      this.root.innerHTML = "";

      this.messageEl = el("div", { class: "sg-message sg-hidden" });

      this.serviceSelect = el("select", {}, []);
      this.serviceSelect.addEventListener("change", () => this.loadSlots());

      this.dateInput = el("input", { type: "date", value: todayISO(), min: todayISO() });
      this.dateInput.addEventListener("change", () => this.loadSlots());

      this.slotsContainer = el("div", { class: "sg-slots" });

      this.nameInput = el("input", { type: "text", placeholder: "Ваше имя", maxlength: "200" });
      this.phoneInput = el("input", { type: "tel", placeholder: "+7 900 000-00-00", maxlength: "30" });

      this.consentCheckbox = el("input", { type: "checkbox", id: "sg-consent" });
      const consentLabel = el("label", { for: "sg-consent" }, [
        document.createTextNode("Согласен(на) на обработку персональных данных согласно "),
        el("a", { href: this.privacyUrl, target: "_blank", rel: "noopener", html: "политике конфиденциальности" }),
      ]);

      this.turnstileContainer = el("div", { class: "sg-turnstile" });

      this.submitBtn = el("button", { class: "sg-submit", type: "button", html: "Записаться" });
      this.submitBtn.addEventListener("click", () => this.submit());

      this.formSection = el(
        "div",
        { class: "sg-hidden" },
        [
          el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Имя")]), this.nameInput]),
          el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Телефон")]), this.phoneInput]),
          el("div", { class: "sg-consent" }, [this.consentCheckbox, consentLabel]),
          this.turnstileContainer,
          this.submitBtn,
        ]
      );

      this.root.appendChild(el("h3", {}, [document.createTextNode("Онлайн-запись")]));
      this.root.appendChild(this.messageEl);
      this.root.appendChild(el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Дата")]), this.dateInput]));
      this.root.appendChild(el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Услуга")]), this.serviceSelect]));
      this.root.appendChild(this.slotsContainer);
      this.root.appendChild(this.formSection);
    }

    showMessage(text, type) {
      this.messageEl.textContent = text;
      this.messageEl.className = "sg-message" + (type ? " sg-" + type : "");
      if (!text) this.messageEl.classList.add("sg-hidden");
    }

    async loadServices() {
      try {
        this.services = await this.api("/services");
        this.serviceSelect.innerHTML = "";
        this.services.forEach((s) => {
          this.serviceSelect.appendChild(
            el("option", { value: s.id, html: `${s.name} (${s.durationMinutes} мин, ${s.price} ₽)` })
          );
        });
        this.loadSlots();
      } catch (err) {
        this.showMessage("Не удалось загрузить список услуг: " + err.message, "error");
      }
    }

    async loadSlots() {
      if (!this.services.length) return;
      this.selectedSlot = null;
      this.formSection.classList.add("sg-hidden");
      this.slotsContainer.innerHTML = '<div class="sg-empty">Загрузка...</div>';
      try {
        const serviceId = this.serviceSelect.value;
        const date = this.dateInput.value;
        this.slots = await this.api(`/slots?date=${date}&service_id=${serviceId}`);
        this.renderSlots();
      } catch (err) {
        this.slotsContainer.innerHTML = "";
        this.showMessage("Не удалось загрузить свободные слоты: " + err.message, "error");
      }
    }

    renderSlots() {
      this.slotsContainer.innerHTML = "";
      if (!this.slots.length) {
        this.slotsContainer.appendChild(el("div", { class: "sg-empty", html: "На эту дату свободных слотов нет." }));
        return;
      }
      this.slots.forEach((slot) => {
        const btn = el("button", { type: "button", class: "sg-slot-btn", html: formatTime(slot.startAt) });
        btn.addEventListener("click", () => this.selectSlot(slot, btn));
        this.slotsContainer.appendChild(btn);
      });
    }

    selectSlot(slot, btn) {
      this.selectedSlot = slot;
      Array.from(this.slotsContainer.children).forEach((c) => c.classList.remove("sg-selected"));
      btn.classList.add("sg-selected");
      this.formSection.classList.remove("sg-hidden");
      this.showMessage("");
      this.maybeRenderTurnstile();
    }

    maybeRenderTurnstile() {
      if (!this.turnstileSiteKey || this.turnstileWidgetId !== null) return;
      const renderWhenReady = () => {
        if (!window.turnstile) return setTimeout(renderWhenReady, 200);
        this.turnstileWidgetId = window.turnstile.render(this.turnstileContainer, {
          sitekey: this.turnstileSiteKey,
          callback: (token) => { this.turnstileToken = token; },
        });
      };
      if (!document.getElementById("sg-turnstile-script")) {
        const script = document.createElement("script");
        script.id = "sg-turnstile-script";
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
        script.async = true;
        document.head.appendChild(script);
      }
      renderWhenReady();
    }

    async submit() {
      this.showMessage("");

      if (!this.selectedSlot) return this.showMessage("Выберите время записи.", "error");
      if (!this.nameInput.value.trim()) return this.showMessage("Укажите имя.", "error");
      if (!this.phoneInput.value.trim()) return this.showMessage("Укажите телефон.", "error");
      if (!this.consentCheckbox.checked) {
        return this.showMessage("Необходимо согласие на обработку персональных данных.", "error");
      }
      if (this.turnstileSiteKey && !this.turnstileToken) {
        return this.showMessage("Подтвердите, что вы не робот.", "error");
      }

      this.submitBtn.disabled = true;
      try {
        const { csrf_token } = await this.api("/csrf-token");

        const booking = await this.api("/bookings", {
          method: "POST",
          headers: { "X-Csrf-Token": csrf_token },
          body: {
            service_id: Number(this.serviceSelect.value),
            start_at: this.selectedSlot.startAt,
            client_name: this.nameInput.value.trim(),
            client_phone: this.phoneInput.value.trim(),
            policy_accepted: true,
            turnstile_token: this.turnstileToken || undefined,
            idempotency_key: `${this.serviceSelect.value}-${this.selectedSlot.startAt}`,
          },
        });

        this.showMessage(
          `Заявка №${booking.id} принята! Мы позвоним вам на ${this.phoneInput.value.trim()} для подтверждения записи.`,
          "success"
        );
        this.formSection.classList.add("sg-hidden");
        this.loadSlots();
      } catch (err) {
        if (err.code === "SLOT_TAKEN" || err.code === "OUTSIDE_AVAILABILITY") {
          this.showMessage("Это время только что заняли. Выберите другое.", "error");
          this.loadSlots();
        } else if (err.code === "TOO_MANY_PENDING") {
          this.showMessage("У вас уже есть неподтверждённые заявки. Дождитесь звонка администратора.", "error");
        } else {
          this.showMessage("Не удалось создать запись: " + err.message, "error");
        }
      } finally {
        this.submitBtn.disabled = false;
      }
    }
  }

  function initAll() {
    document.querySelectorAll("[data-slotguard-widget]").forEach((root) => {
      if (!root.dataset.sgInitialized) {
        root.dataset.sgInitialized = "1";
        root.sgWidget = new SlotGuardWidget(root);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAll);
  } else {
    initAll();
  }
})();
