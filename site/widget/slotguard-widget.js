/**
 * SlotGuard booking widget — vanilla JS, no build step, no dependencies.
 * Embed:
 *   <div data-slotguard-widget
 *        data-api-base="https://api.example.com/api"
 *        data-api-key="site-dev-key"
 *        data-captcha-sitekey="ysc1_..."     (опционально, ключ клиента Яндекс SmartCaptcha)
 *        data-consent-url="/consent.html"
 *        data-privacy-url="/privacy.html"
 *        data-featured='["Название", ...]'   (опционально, услуги в группу «Популярные»)
 *        data-exclude='["Название", ...]'></div>  (опционально, услуги, которые отдельно не бронируются)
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
        // "text" — для любых данных из API и ввода пользователя (без интерпретации как HTML);
        else if (key === "text") node.textContent = attrs[key];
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

  // Случайный ключ на одну попытку записи: защищает от двойной отправки (двойной клик, ретрай),
  // но не позволяет постороннему подобрать ключ чужой заявки.
  function newIdempotencyKey() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function addDaysISO(iso, days) {
    const d = new Date(`${iso}T00:00:00`);
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function formatDay(iso) {
    return new Date(`${iso}T00:00:00`).toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "long" });
  }

  // Сколько дней вперёд искать ближайшее свободное время, если на выбранную дату его нет.
  const NEXT_FREE_LOOKAHEAD_DAYS = 31;

  // ---------- Российский номер телефона: маска +7 (XXX) XXX-XX-XX ----------
  // 10 цифр после кода страны; первая 7 или 8 считается кодом страны («8 953…» = «+7 953…»).
  function phoneDigits(value) {
    let digits = String(value || "").replace(/\D/g, "");
    if (digits[0] === "7" || digits[0] === "8") digits = digits.slice(1);
    return digits.slice(0, 10);
  }

  function formatPhone(national) {
    if (!national) return "+7";
    let out = "+7 (" + national.slice(0, 3);
    if (national.length > 3) out += ") " + national.slice(3, 6);
    if (national.length > 6) out += "-" + national.slice(6, 8);
    if (national.length > 8) out += "-" + national.slice(8, 10);
    return out;
  }

  /** Поле телефона: только цифры, +7 подставляется само, не больше 10 цифр номера. */
  function attachPhoneMask(input) {
    input.setAttribute("inputmode", "tel");
    input.setAttribute("autocomplete", "tel");
    input.setAttribute("maxlength", "18");
    let lastDigits = "";
    input.addEventListener("focus", () => {
      if (!input.value) input.value = "+7";
    });
    input.addEventListener("blur", () => {
      if (input.value === "+7") input.value = "";
    });
    input.addEventListener("input", (e) => {
      // Цифры номера без кода страны. Поле уже начинается с «+7» — всё после него и есть номер,
      // но привычные «8…»/«7…» в начале пустого номера (или вставка «8 953…») — это тоже код страны.
      const raw = String(input.value || "");
      let digits = raw.startsWith("+7") ? raw.slice(2).replace(/\D/g, "") : raw.replace(/\D/g, "");
      if ((!raw.startsWith("+7") || !lastDigits || digits.length > 10) && (digits[0] === "7" || digits[0] === "8")) {
        digits = digits.slice(1);
      }
      digits = digits.slice(0, 10);
      // Стёрли скобку/дефис — цифры не изменились: стираем и последнюю цифру, иначе маска «залипнет»
      if (e.inputType === "deleteContentBackward" && digits === lastDigits) digits = digits.slice(0, -1);
      lastDigits = digits;
      input.value = digits || e.inputType !== "deleteContentBackward" ? formatPhone(digits) : "";
    });
  }

  /** +7XXXXXXXXXX, если введён полный номер, иначе null. */
  function fullPhone(input) {
    const digits = phoneDigits(input.value);
    return digits.length === 10 ? "+7" + digits : null;
  }

  function rub(n) {
    return `${Math.round(Number(n)).toLocaleString("ru-RU")} ₽`;
  }

  function sessionsWord(n) {
    return n === 1 ? "сеанс" : n < 5 ? "сеанса" : "сеансов";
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
      this.captchaSiteKey = root.dataset.captchaSitekey || "";
      this.privacyUrl = root.dataset.privacyUrl || "/privacy.html";
      this.consentUrl = root.dataset.consentUrl || "/consent.html";

      this.services = [];
      this.slots = [];
      this.courseSessions = 1; // 1 — разовый сеанс, 5/10 — курс (запись — его первый сеанс)
      this.selectedSlot = null;
      this.captchaToken = "";
      this.captchaWidgetId = null;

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
        method: options.method || "GET", redirect:"error",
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
      this.root.replaceChildren();

      this.messageEl = el("div", { class: "sg-message sg-hidden" });

      this.serviceSelect = el("select", {}, []);
      this.serviceSelect.addEventListener("change", () => {
        document.dispatchEvent(new Event("site:service"));
        this.renderCourseOptions();
        this.loadSlots();
      });

      // Сколько сеансов покупает клиент: цены курсов приходят из API вместе с услугой
      this.courseOptions = el("div", { class: "sg-course-options", role: "radiogroup", "aria-label": "Количество сеансов" });
      this.courseNote = el("p", { class: "sg-course-note sg-hidden" });
      // Предупреждение из описания услуги (абзац с «⚠️», напр. аллергия на мёд)
      this.serviceWarning = el("p", { class: "sg-warning sg-hidden" });

      this.dateInput = el("input", { type: "date", value: todayISO(), min: todayISO() });
      this.dateInput.addEventListener("change", () => this.loadSlots());

      this.slotsContainer = el("div", { class: "sg-slots" });

      this.nameInput = el("input", { type: "text", placeholder: "Ваше имя", maxlength: "200" });
      this.phoneInput = el("input", { type: "tel", placeholder: "+7 (900) 000-00-00" });
      this.referrerInput = el("input", { type:"text", maxlength:"21", placeholder:"Введите код приглашения", autocomplete:"off" });
      // Ловушка для ботов: поле невидимо и недоступно с клавиатуры, люди его не заполняют
      this.honeypotInput = el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off", "aria-hidden": "true" });
      attachPhoneMask(this.phoneInput);


      // Согласие на обработку персональных данных — отдельным документом и отдельной
      // галочкой, которая не стоит заранее (152-ФЗ). Политика — ссылкой для ознакомления.
      this.consentCheckbox = el("input", { type: "checkbox", id: "sg-consent" });
      const consentLabel = el("label", { for: "sg-consent" }, [
        document.createTextNode("Даю "),
        el("a", { href: this.consentUrl, target: "_blank", rel: "noopener", text: "согласие на обработку персональных данных" }),
      ]);
      const policyNote = el("p", { class: "sg-policy-note" }, [
        document.createTextNode("Запись для взрослых 18+. Не передавайте медицинские сведения. Как мы обрабатываем и защищаем данные — в "),
        el("a", { href: this.privacyUrl, target: "_blank", rel: "noopener", text: "Политике обработки персональных данных" }),
        document.createTextNode("."),
      ]);

      this.captchaContainer = el("div", { class: "sg-captcha" });

      this.submitBtn = el("button", { class: "sg-submit", type: "button", text: "Записаться" });
      this.submitBtn.addEventListener("click", () => this.submit());

      this.formSection = el(
        "div",
        { class: "sg-hidden" },
        [
          el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Имя")]), this.nameInput]),
          el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Телефон")]), this.phoneInput]),
          el("div", { class: "sg-field" }, [
            el("label", {}, [document.createTextNode("Вас пригласил друг? Код приглашения (необязательно)")]),
            this.referrerInput,
            el("p", {
              class: "sg-field-hint",
              text: "После подтверждения записи код появится в этой вкладке или в личном чате записи VK или MAX. Для новых клиентов: скидка 15% на первый визит вместо 10%, а другу — бонус 15%.",
            }),
          ]),
          el("div", { class: "sg-hp", "aria-hidden": "true" }, [this.honeypotInput]),
          el("div", { class: "sg-consent" }, [this.consentCheckbox, consentLabel]),
          policyNote,
          this.captchaContainer,
          this.submitBtn,
        ]
      );

      this.root.appendChild(el("h3", {}, [document.createTextNode("Онлайн-запись")]));
      this.root.appendChild(this.messageEl);
      this.root.appendChild(el("div", { class: "sg-field" }, [
        el("label", {}, [document.createTextNode("Услуга")]),
        this.serviceSelect,
        this.serviceWarning,
      ]));
      this.root.appendChild(el("div", { class: "sg-field" }, [
        el("label", {}, [document.createTextNode("Сколько сеансов")]),
        this.courseOptions,
        this.courseNote,
      ]));
      this.root.appendChild(el("div", { class: "sg-field" }, [el("label", {}, [document.createTextNode("Дата")]), this.dateInput]));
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
        this.serviceSelect.replaceChildren();
        // data-featured='["Название", ...]' — эти услуги выводятся первыми, в отдельной группе
        let featuredNames = [];
        try { featuredNames = JSON.parse(this.root.dataset.featured || "[]"); } catch (e) { featuredNames = []; }
        // data-exclude — услуги, которые отдельно не бронируются (напр. часть комплексов)
        let excludeNames = [];
        try { excludeNames = JSON.parse(this.root.dataset.exclude || "[]"); } catch (e) { excludeNames = []; }
        // Сервер помечает услуги, которые отдельно не бронируются (bookable: false)
        this.services = this.services.filter((s) => s.bookable !== false && !excludeNames.includes(s.name));
        const option = (s) => el("option", { value: s.id, text: `${s.name} (${s.durationMinutes} мин, ${s.price} ₽)` });
        // Популярные: из data-featured, а если не задан — по featuredOrder от сервера
        const featured = featuredNames.length
          ? featuredNames.map((n) => this.services.find((s) => s.name === n)).filter(Boolean)
          : this.services
              .filter((s) => s.featuredOrder !== null && s.featuredOrder !== undefined)
              .sort((a, b) => a.featuredOrder - b.featuredOrder);
        if (featured.length) {
          const rest = this.services.filter((s) => !featured.includes(s));
          const g1 = el("optgroup", { label: "Популярные" });
          featured.forEach((s) => g1.appendChild(option(s)));
          const g2 = el("optgroup", { label: "Все услуги" });
          rest.forEach((s) => g2.appendChild(option(s)));
          this.serviceSelect.appendChild(g1);
          this.serviceSelect.appendChild(g2);
          this.serviceSelect.value = String(featured[0].id);
        } else {
          this.services.forEach((s) => this.serviceSelect.appendChild(option(s)));
        }
        this.renderCourseOptions();
        this.loadSlots();
      } catch (err) {
        this.showMessage("Не получилось загрузить список услуг. Обновите страницу или позвоните нам — запишем по телефону.", "error");
      }
    }

    selectedService() {
      return this.services.find((s) => String(s.id) === this.serviceSelect.value);
    }

    /** Выбрать количество сеансов снаружи (напр. кнопка «Купить курс» у абонемента на сайте). */
    setCourse(sessions) {
      this.courseSessions = sessions;
      this.renderCourseOptions();
    }

    renderCourseOptions() {
      const service = this.selectedService();
      this.courseOptions.replaceChildren();
      if (!service) return;
      const warning = String(service.description || "").split(/\n\s*\n/).find((p) => p.trim().startsWith("⚠️"));
      this.serviceWarning.textContent = warning ? warning.trim() : "";
      this.serviceWarning.classList.toggle("sg-hidden", !warning);
      const options = [{ sessions: 1, price: Number(service.price), discountPercent: 0 }].concat(service.courses || []);
      if (!options.some((o) => o.sessions === this.courseSessions)) this.courseSessions = 1;
      options.forEach((o) => {
        const active = o.sessions === this.courseSessions;
        const btn = el("button", {
          type: "button",
          class: "sg-course-btn" + (active ? " sg-selected" : ""),
          role: "radio",
          "aria-checked": active ? "true" : "false",
        }, [
          el("span", { class: "sg-course-count", text: `${o.sessions} ${sessionsWord(o.sessions)}` }),
          el("span", { class: "sg-course-price", text: rub(o.price) }),
          el("span", {
            class: "sg-course-save",
            text: o.discountPercent ? `−${o.discountPercent}% · ${rub(o.price / o.sessions)} за сеанс` : "разовый визит",
          }),
        ]);
        btn.addEventListener("click", () => this.setCourse(o.sessions));
        this.courseOptions.appendChild(btn);
      });
      const course = options.find((o) => o.sessions === this.courseSessions);
      if (this.courseSessions > 1) {
        this.courseNote.textContent =
          `Сейчас выберите время первого сеанса — остальные ${this.courseSessions - 1} мастер согласует с вами. ` +
          `Курс действует ${course.validityMonths} мес., оплата на месте при первом визите. ` +
          "Курс уже со скидкой, поэтому скидки первого визита и «Приведи друга» к нему не добавляются " +
          "(если вас пригласил друг — укажите его код, свой бонус он получит).";
        this.courseNote.classList.remove("sg-hidden");
      } else {
        this.courseNote.classList.add("sg-hidden");
      }
      this.submitBtn.textContent = this.courseSessions > 1 ? `Оформить курс и записаться` : "Записаться";
    }

    async loadSlots() {
      if (!this.services.length) return;
      this.selectedSlot = null;
      this.formSection.classList.add("sg-hidden");
      this.slotsContainer.replaceChildren(el("div", { class: "sg-empty", text: "Загрузка..." }));
      // Ответы могут прийти не по порядку (быстро переключали дату/услугу) — рисуем только последний.
      const requestId = (this.slotsRequestId = (this.slotsRequestId || 0) + 1);
      try {
        const serviceId = this.serviceSelect.value;
        const date = this.dateInput.value;
        const slots = await this.api(`/slots?date=${encodeURIComponent(date)}&service_id=${encodeURIComponent(serviceId)}`);
        if (requestId !== this.slotsRequestId) return;
        this.slots = slots;
        this.renderSlots();
        if (!slots.length) this.suggestNextFreeDay(serviceId, date, requestId);
      } catch (err) {
        if (requestId !== this.slotsRequestId) return;
        this.slotsContainer.replaceChildren();
        this.showMessage("Не получилось загрузить свободное время. Попробуйте ещё раз или позвоните нам.", "error");
      }
    }

    // На выбранную дату пусто — не оставляем клиента перебирать даты вслепую, а сразу
    // предлагаем ближайший день, где есть время под эту услугу.
    async suggestNextFreeDay(serviceId, date, requestId) {
      let counts;
      try {
        counts = await this.api(
          `/availability?from=${addDaysISO(date, 1)}&to=${addDaysISO(date, 1 + NEXT_FREE_LOOKAHEAD_DAYS)}` +
            `&service_id=${encodeURIComponent(serviceId)}`
        );
      } catch (err) {
        return; // подсказка необязательна — остаётся обычное «нет времени»
      }
      if (requestId !== this.slotsRequestId) return;
      const nextDay = Object.keys(counts).filter((d) => counts[d] > 0).sort()[0];
      const hint = this.slotsContainer.querySelector(".sg-empty");
      if (!hint) return;
      if (!nextDay) {
        hint.textContent = "В ближайший месяц свободного времени на эту услугу нет. Позвоните нам — постараемся подобрать время.";
        return;
      }
      const btn = el("button", { type: "button", class: "sg-next-free", text: `Ближайшее свободное: ${formatDay(nextDay)} →` });
      btn.addEventListener("click", () => {
        this.dateInput.value = nextDay;
        this.loadSlots();
      });
      this.slotsContainer.appendChild(btn);
    }

    renderSlots() {
      this.slotsContainer.replaceChildren();
      if (!this.slots.length) {
        this.slotsContainer.appendChild(el("div", { class: "sg-empty", text: "На эту дату свободного времени нет." }));
        return;
      }
      this.slots.forEach((slot) => {
        const btn = el("button", { type: "button", class: "sg-slot-btn", text: formatTime(slot.startAt) });
        btn.addEventListener("click", () => this.selectSlot(slot, btn));
        this.slotsContainer.appendChild(btn);
      });
    }

    selectSlot(slot, btn) {
      this.selectedSlot = slot;
      document.dispatchEvent(new Event("site:slot"));
      this.idempotencyKey = newIdempotencyKey();
      Array.from(this.slotsContainer.children).forEach((c) => c.classList.remove("sg-selected"));
      btn.classList.add("sg-selected");
      this.formSection.classList.remove("sg-hidden");
      this.showMessage("");
      (window.slotGuardPolicy || Promise.resolve({})).then(policy => {
        if (policy.captcha) this.maybeRenderCaptcha();
        else if(this.captchaSiteKey) this.showMessage("Онлайн-запись временно недоступна. Свяжитесь со студией.");
      });
    }

    // Загрузка только при разрешении сервера.
    maybeRenderCaptcha() {
      if (!this.captchaSiteKey || this.captchaWidgetId !== null) return;
      const origin = "https://captcha.lavie-massage.ru";
      const frame = document.createElement("iframe");
      this.captchaWidgetId = frame;
      this.captchaToken = "";
      frame.title = "Проверка SmartCaptcha";
      frame.sandbox = "allow-scripts allow-forms allow-same-origin";
      frame.referrerPolicy = "no-referrer";
      frame.style.cssText = "display:block;width:100%;height:124px;border:0";
      const status = el("div", { class:"sg-policy-note", text:"Загружаем проверку…" });
      status.style.margin = "8px 0";
      status.setAttribute("role","status");
      const retry = el("button",{type:"button",class:"sg-slot-btn",text:"Загрузить проверку заново"});
      retry.style.width = "auto";
      let timer, compact = 124, challenge = false, started = false;
      const arm = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(()=>fail("Проверка не отвечает. Повторите попытку."),ms);
      };
      const reset = () => {
        clearTimeout(timer);
        window.removeEventListener("message",listen);
        frame.remove();
        this.captchaWidgetId = null;
        this.captchaToken = "";
        this.captchaContainer.replaceChildren();
      };
      const fail = text => {
        if(this.captchaWidgetId !== frame) return;
        reset();
        status.textContent = text;
        this.captchaContainer.replaceChildren(status,retry);
      };
      retry.onclick = () => {
        if (this.captchaWidgetId && this.captchaWidgetId !== frame) return;
        reset();
        this.maybeRenderCaptcha();
      };
      const listen = e => {
        if(this.captchaWidgetId !== frame || e.source !== frame.contentWindow || e.origin !== origin) return;
        const d = e.data;
        if(d === "ready" && !started) {
          started = true;
          frame.contentWindow.postMessage({sitekey:this.captchaSiteKey}, origin);
          return;
        }
        if(!started) return;
        if(["network-error","javascript-error","failed"].includes(d))
          return fail("Не удалось выполнить проверку. Проверьте соединение и попробуйте ещё раз.");
        if(d === "token-expired") return fail("Срок проверки истёк. Пройдите её ещё раз.");
        if(Number.isFinite(d?.height)) compact = Math.min(280,Math.max(124,d.height+8));
        if(d === "challenge-visible" || d === "challenge-hidden") {
          challenge = d === "challenge-visible";
          if(challenge) frame.scrollIntoView({block:"center"});
        }
        frame.style.height = challenge ? "min(680px, 85dvh)" : compact+"px";
        if(typeof d?.token === "string" && d.token.length > 0) {
          this.captchaToken = d.token;
          clearTimeout(timer);
          status.textContent = "Проверка пройдена";
        } else if(!this.captchaToken && ["loaded","challenge-visible","challenge-hidden"].includes(d)) {
          status.textContent = challenge ? "Выполните дополнительное задание" : "Подтвердите, что вы не робот";
          arm(challenge ? 180000 : 90000);
        }
      };
      this.resetCaptcha = reset;
      window.addEventListener("message",listen);
      frame.src = origin + "/captcha-frame.html";
      this.captchaContainer.replaceChildren(frame,status,retry);
      arm(20000);
    }

    showInvitation(id, proof) {
      // Keep the receipt in this tab only, outside analytics and URLs.
      const result = el("p", {role:"status", text:"Оставьте вкладку открытой. После подтверждения записи здесь появится код для друга."});
      const button = el("button", {type:"button",class:"sg-next-free",text:"Проверить мой код"});
      this.messageEl.append(result, button);
      let timer, attempts = 0;
      const check = async () => {
        clearTimeout(timer);
        if (!button.isConnected || button.disabled) return;
        button.disabled = true;
        try {
          const { csrf_token } = await this.api("/csrf-token");
          const { code } = await this.api("/bookings/" + id + "/invitation", {
            method:"POST", headers:{"X-Csrf-Token":csrf_token}, body:{proof},
          });
          if (code) {
            result.textContent = "Ваш код для друга: " + code + " · https://lavie-massage.ru/#invite=" + code;
            button.remove();
            return;
          }
          result.textContent = "Код пока недоступен. Если запись уже подтверждена, уточните код у мастера или в чате первой записи.";
        } catch {
          result.textContent = "Не удалось получить код. Повторите проверку позже.";
        } finally {
          button.disabled = false;
        }
        if (++attempts < 20 && button.isConnected) timer = setTimeout(check, 30000);
      };
      button.addEventListener("click", check);
      timer = setTimeout(check, 30000);
    }

    async submit() {
      this.showMessage("");

      if (!this.selectedSlot) return this.showMessage("Выберите время записи.", "error");
      if (!this.nameInput.value.trim()) return this.showMessage("Укажите имя.", "error");
      const clientPhone = fullPhone(this.phoneInput);
      if (!clientPhone) return this.showMessage("Укажите номер телефона полностью: +7 и 10 цифр.", "error");
      const referrer = this.referrerInput.value.trim().toUpperCase();
      if (referrer && !/^LAVI-[A-F0-9]{16}$/.test(referrer))
        return this.showMessage("Проверьте код приглашения. Можно оставить поле пустым.", "error");
      if (!this.consentCheckbox.checked) {
        return this.showMessage("Необходимо согласие на обработку персональных данных.", "error");
      }
      if (this.captchaSiteKey && !this.captchaToken) {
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
            client_phone: clientPhone,
            consent_version:"consent-1", referral_code: referrer || undefined,
            policy_accepted: true,
            captcha_token: this.captchaToken || undefined,
            idempotency_key: this.idempotencyKey || newIdempotencyKey(),
            course_sessions: this.courseSessions,
            website: this.honeypotInput.value || undefined,
          },
        });

        if (!Number.isInteger(booking.id) || booking.id<=0) throw new Error("Invalid booking response");
        this.resetCaptcha?.();
        this.referrerInput.value="";
        this.root.querySelector(".invite-prefill")?.remove();
        // Для аналитики сайта (Яндекс Метрика и т.п.) — виджет сам ничего никуда не отправляет
        this.root.dispatchEvent(new CustomEvent("slotguard:booked", {
          bubbles: true,
          detail: {
            courseSessions: booking.courseSessions || 1,
          },
        }));

        const coursePart = booking.courseSessions > 1
          ? ` Курс из ${booking.courseSessions} сеансов за ${rub(booking.coursePrice)}, это первый сеанс.`
          : "";
        const referralPart = booking.referral ? ` ${booking.referral.message}` : "";
        this.showMessage(
          `Заявка №${booking.id} принята!${coursePart} Мастер позвонит вам на ${formatPhone(phoneDigits(clientPhone))}, ` +
            `чтобы подтвердить время.${referralPart}`,
          "success"
        );
        if (booking.invitation_proof) this.showInvitation(booking.id, booking.invitation_proof);
        this.formSection.classList.add("sg-hidden");
        this.idempotencyKey = null;
        this.loadSlots();
      } catch (err) {
        if(this.captchaWidgetId){this.resetCaptcha();this.maybeRenderCaptcha();}
        if (err.code === "SLOT_TAKEN" || err.code === "OUTSIDE_AVAILABILITY") {
          this.showMessage("Это время только что заняли. Выберите другое.", "error");
          this.loadSlots();
        } else if (err.code === "START_TOO_SOON") {
          this.showMessage("Это время уже недоступно: до начала осталось слишком мало времени. Выберите другое.", "error");
          this.loadSlots();
        } else if (err.code === "TOO_MANY_PENDING") {
          this.showMessage("У вас уже есть неподтверждённые заявки. Дождитесь звонка мастера.", "error");
        } else if (["INVALID_PHONE", "BLOCKED", "TOO_MANY_BOOKINGS", "BOT_DETECTED"].includes(err.code)) {
          this.showMessage(err.message, "error");
        } else if (err.code === "CAPTCHA_FAILED") {
          this.showMessage("Подтвердите, что вы не робот, и отправьте заявку ещё раз.", "error");
        } else if (err.status === 429) {
          this.showMessage(err.message, "error"); // текст лимита уже по-русски, с сервера
        } else {
          this.showMessage("Не получилось отправить заявку. Попробуйте ещё раз или позвоните нам.", "error");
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
