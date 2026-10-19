(function () {
  "use strict";

  var header = document.getElementById("siteHeader");
  window.addEventListener("scroll", function () {
    header.classList.toggle("is-scrolled", window.scrollY > 12);
  });

  var navToggle = document.getElementById("navToggle");
  navToggle.addEventListener("click", function () {
    header.classList.toggle("nav-open");
  });
  document.querySelectorAll(".main-nav a").forEach(function (link) {
    link.addEventListener("click", function () {
      header.classList.remove("nav-open");
    });
  });

  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.15 }
  );
  document.querySelectorAll(".reveal").forEach(function (el) {
    observer.observe(el);
  });

  // Реальные фото услуг (нарезаны из предоставленного коллажа) — ключ строго совпадает с
  // Service.name в каталоге (см. backend/prisma/seed.ts). Если для услуги фото нет — используем
  // SVG-заглушку ниже (PHOTO_BAND_SVG) как резервный вариант.
  var SERVICE_IMAGES = {
    "Массаж головы": "01-golovy.jpg",
    "Массаж лица": "02-litsa.jpg",
    "Экспресс-лицо": "03-ekspress-litso.jpg",
    "Массаж ШВЗ": "04-shvz.jpg",
    "Массаж спины": "05-spiny.jpg",
    "Массаж грудной клетки": "06-grudnoy-kletki.jpg",
    "Массаж живота": "07-zhivota.jpg",
    "Массаж рук": "08-ruk.jpg",
    "Массаж ног": "09-nog.jpg",
    "Лимфодренажный массаж, 1 зона": "10-limfodrenazh-1zona.jpg",
    "Лимфодренажный массаж тела": "11-limfodrenazh-tela.jpg",
    "Антицеллюлитный массаж, 1 зона": "12-antitsellyulit-1zona.jpg",
    "Антицеллюлитный массаж тела": "13-antitsellyulit-tela.jpg",
    "Баночный массаж, 1 зона": "14-banochny-1zona.jpg",
    "Медовый массаж, 1 зона": "15-medovy-1zona.jpg",
    "Общий массаж тела": "16-obschiy-massazh.jpg",
    "«Отдых»": "17-otdyh.jpg",
    "«Антистресс»": "18-antistress.jpg",
    "«Офисный»": "19-ofisny.jpg",
    "«Общий + лицо»": "20-obschiy-litso.jpg",
    "«Лёгкие ножки»": "21-legkie-nozhki.jpg",
    "«Антицеллюлитный уход»": "22-antitsellyulit-uhod.jpg",
    "«Стройность»": "23-stroynost.jpg",
    "«Медовое очищение»": "24-medovoe-ochischenie.jpg",
    "«Баночный антицеллюлитный уход»": "25-banochny-antitsellyulit.jpg",
    // LPG — временные сгенерированные кадры; заменить реальными фото аппарата кабинета.
    "LPG-массаж: лимфодренаж": "26-lpg-limfodrenazh.jpg",
    "LPG-массаж: антицеллюлитный": "27-lpg-antitsellyulit.jpg",
  };

  // Иллюстрированный "фото-блок" — резервный вариант для услуги без фото в SERVICE_IMAGES.
  var PHOTO_BAND_SVG = {
    manual:
      '<svg viewBox="0 0 200 140" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<path d="M60 90c0-22 18-40 40-40s40 18 40 40" stroke="#f4efe2" stroke-opacity="0.55" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M100 50V30M84 54l-10-16M116 54l10-16" stroke="#f4efe2" stroke-opacity="0.55" stroke-width="1.4" stroke-linecap="round"/>' +
      '<ellipse cx="100" cy="102" rx="52" ry="10" stroke="#f4efe2" stroke-opacity="0.35" stroke-width="1.2"/>' +
      "</svg>",
    apparatus:
      '<svg viewBox="0 0 200 140" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<rect x="68" y="42" width="64" height="46" rx="10" stroke="#f4efe2" stroke-opacity="0.55" stroke-width="1.4"/>' +
      '<path d="M100 88v14M84 110h32" stroke="#f4efe2" stroke-opacity="0.55" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M56 65h12M132 65h12M100 30v12" stroke="#f4efe2" stroke-opacity="0.4" stroke-width="1.2" stroke-linecap="round"/>' +
      '<circle cx="100" cy="65" r="9" stroke="#f4efe2" stroke-opacity="0.7" stroke-width="1.4"/>' +
      "</svg>",
  };

  // Топ-программы: самый устойчивый спрос на рынке массажа (спина/шея, общий массаж, коррекция
  // фигуры) + высокий средний чек и курсовая повторяемость. Цены/длительность берём из API по name,
  // здесь только маркетинговая подача. parts — состав комплекса для расчёта экономии.
  var FEATURED = [
    { name: "Массаж спины", tag: "Популярное", hook: "Снимает напряжение от сидячей работы и нагрузок" },
    { name: "«Офисный»", tag: "Выгодно", hook: "Спина, шея, голова и лицо за один визит",
      parts: ["Массаж спины", "Массаж ШВЗ", "Массаж головы", "Экспресс-лицо"] },
    { name: "«Общий + лицо»", tag: "Отдых", hook: "Расслабление всего тела и уход за лицом",
      parts: ["Общий массаж тела", "Экспресс-лицо"] },
    { name: "Антицеллюлитный массаж тела", tag: "Для фигуры", hook: "Системная работа над контурами и кожей" },
    { name: "LPG-массаж: антицеллюлитный", tag: "LPG", hook: "Аппаратный уход, лучший результат — курсом" },
    { name: "Лимфодренажный массаж тела", tag: "Для фигуры", hook: "Против отёков и ощущения тяжести" },
  ];
  var QUICK_PICKS = 4;

  // Отдельно не бронируются (см. описание в seed.ts) — только в составе комплексов.
  // В прайсе, форме записи и «от N ₽» их не показываем, но цену используем для расчёта экономии.
  var NOT_BOOKABLE = ["Экспресс-лицо"];

  // Прайс сгруппирован по задаче клиента, а не по «ручной / комплекс»: так похожие услуги
  // стоят рядом и видно, чем они отличаются. Услуга без группы попадёт в «Другое».
  var GOALS = [
    { key: "back", title: "Спина и шея", names: ["Массаж ШВЗ", "«Отдых»", "«Антистресс»", "Массаж грудной клетки"] },
    { key: "body", title: "Всё тело и расслабление", names: ["Общий массаж тела", "Массаж живота", "Массаж рук"] },
    { key: "face", title: "Лицо и голова", names: ["Массаж лица", "Массаж головы"] },
    { key: "legs", title: "Ноги и отёки", names: ["Массаж ног", "«Лёгкие ножки»", "Лимфодренажный массаж, 1 зона", "LPG-массаж: лимфодренаж"] },
    { key: "figure", title: "Фигура и антицеллюлит", names: ["«Стройность»", "«Антицеллюлитный уход»", "«Баночный антицеллюлитный уход»",
      "«Медовое очищение»", "Антицеллюлитный массаж, 1 зона", "Баночный массаж, 1 зона", "Медовый массаж, 1 зона"] },
  ];

  // Короткий состав комплекса для строки прайса (полный — в «Подробнее» из описания услуги).
  var COMPOSITION = {
    "«Отдых»": "спина + экспресс-уход за лицом",
    "«Антистресс»": "шея и плечи + голова + экспресс-уход за лицом",
    "«Офисный»": "спина + шея + голова + экспресс-уход за лицом",
    "«Общий + лицо»": "общий массаж + экспресс-уход за лицом",
    "«Лёгкие ножки»": "массаж ног + лимфодренаж ног",
    "«Антицеллюлитный уход»": "антицеллюлитный + лимфодренаж, 1 зона",
    "«Стройность»": "антицеллюлитный + лимфодренаж всего тела",
    "«Медовое очищение»": "медовый + баночный, 1 зона",
    "«Баночный антицеллюлитный уход»": "баночный + антицеллюлитный, 1 зона",
  };

  (function () {
    var w = document.querySelector("[data-slotguard-widget]");
    if (!w) return;
    w.dataset.featured = JSON.stringify(FEATURED.map(function (f) { return f.name; }));
    w.dataset.exclude = JSON.stringify(NOT_BOOKABLE);
  })();

  var allServices = [];
  var activeFilter = "all";

  // Абзац описания, начинающийся с «⚠️» (напр. аллергия на мёд), показываем отдельной
  // заметной плашкой — в строке прайса, в «Подробнее» и в форме записи.
  function warningOf(service) {
    var parts = String(service.description || "").split(/\n\s*\n/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].trim().indexOf("⚠️") === 0) return parts[i].trim();
    }
    return null;
  }

  function isBookable(service) {
    return NOT_BOOKABLE.indexOf(service.name) === -1;
  }

  function goalOf(service) {
    for (var i = 0; i < GOALS.length; i++) {
      if (GOALS[i].names.indexOf(service.name) !== -1) return GOALS[i].key;
    }
    return "other";
  }

  function rub(n) {
    return Math.round(Number(n)).toLocaleString("ru-RU") + " ₽";
  }

  function plainName(service) {
    return service.name.replace(/[«»]/g, "");
  }

  function serviceByName(name) {
    return allServices.filter(function (s) { return s.name === name; })[0];
  }

  function isFeatured(service) {
    return FEATURED.some(function (f) { return f.name === service.name; });
  }

  function photoHtml(service, imageFile) {
    return imageFile
      ? '<img src="images/services/' + imageFile + '" alt="" loading="lazy">'
      : PHOTO_BAND_SVG[service.category] || PHOTO_BAND_SVG.manual;
  }

  function makeButton(cls, text, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  }

  function savingFor(conf) {
    if (!conf.parts) return 0;
    var svc = serviceByName(conf.name);
    var sum = 0;
    for (var i = 0; i < conf.parts.length; i++) {
      var part = serviceByName(conf.parts[i]);
      if (!part) return 0;
      sum += Number(part.price);
    }
    return svc && sum > Number(svc.price) ? sum - Number(svc.price) : 0;
  }

  function renderFeatured() {
    var grid = document.getElementById("featuredGrid");
    grid.innerHTML = "";
    var shown = [];
    FEATURED.forEach(function (conf) {
      var service = serviceByName(conf.name);
      if (!service) return;
      shown.push(service);
      var imageFile = SERVICE_IMAGES[service.name];
      var saving = savingFor(conf);
      var card = document.createElement("article");
      card.className = "featured-card reveal";
      card.innerHTML =
        '<div class="featured-photo service-photo--' + service.category + '">' + photoHtml(service, imageFile) +
        '<span class="featured-tag"></span></div>' +
        '<div class="featured-body">' +
        '<h3></h3><p class="featured-hook"></p>' +
        '<div class="featured-price-row"><span class="featured-price"></span>' +
        '<span class="featured-duration"></span></div>' +
        '<div class="featured-course"></div>' +
        '<div class="featured-actions"></div></div>';
      card.querySelector(".featured-tag").textContent = conf.tag;
      card.querySelector("h3").textContent = plainName(service);
      card.querySelector(".featured-hook").textContent = conf.hook;
      card.querySelector(".featured-price").textContent = rub(service.price);
      card.querySelector(".featured-duration").textContent = service.durationMinutes + " мин";
      card.querySelector(".featured-course").textContent = saving
        ? "Выгоднее раздельных процедур на " + rub(saving)
        : courseOf(service, 10)
          ? "Курс из 10 сеансов — " + rub(courseOf(service, 10).price / 10) + " за визит"
          : "";
      var actions = card.querySelector(".featured-actions");
      actions.appendChild(makeButton("btn btn-primary btn-sm", "Записаться", function () {
        selectServiceInWidget(service.id);
      }));
      actions.appendChild(makeButton("btn btn-ghost btn-sm", "Подробнее", function () {
        openServiceModal(service, imageFile);
      }));
      var photo = card.querySelector(".featured-photo");
      photo.style.cursor = "pointer";
      photo.addEventListener("click", function () { openServiceModal(service, imageFile); });
      grid.appendChild(card);
      observer.observe(card);
    });
    if (!shown.length) grid.innerHTML = '<div class="services-error">Популярные программы скоро появятся.</div>';
    renderQuickPicks(shown.slice(0, QUICK_PICKS));
  }

  function renderQuickPicks(services) {
    var box = document.getElementById("quickPicks");
    var list = document.getElementById("quickPicksList");
    list.innerHTML = "";
    services.forEach(function (service) {
      list.appendChild(makeButton("quick-chip", plainName(service) + " · " + rub(service.price), function () {
        selectServiceInWidget(service.id, true);
      }));
    });
    box.hidden = !services.length;
  }

  function renderServiceRow(service) {
    var imageFile = SERVICE_IMAGES[service.name];
    var row = document.createElement("div");
    row.className = "price-row reveal";
    row.innerHTML =
      '<div class="price-thumb service-photo--' + service.category + '">' + photoHtml(service, imageFile) + "</div>" +
      '<div class="price-info"><h3></h3><span class="price-sub"></span><span class="price-warning" hidden></span></div>' +
      '<div class="price-cost"></div>' +
      '<div class="price-actions"></div>';
    row.querySelector("h3").textContent = plainName(service);
    var warning = warningOf(service);
    if (warning) {
      var warnEl = row.querySelector(".price-warning");
      warnEl.textContent = warning.replace(/^⚠️\s*Важно:\s*/, "⚠️ ").replace(/ — .*$/, "");
      warnEl.hidden = false;
    }
    var composition = COMPOSITION[service.name];
    row.querySelector(".price-sub").textContent =
      (composition ? "Комплекс: " + composition + " · " : "") + service.durationMinutes + " мин";
    row.querySelector(".price-cost").textContent = rub(service.price);
    var actions = row.querySelector(".price-actions");
    actions.appendChild(makeButton("service-more", "Подробнее", function () {
      openServiceModal(service, imageFile);
    }));
    // На телефоне кнопки «Подробнее» нет (места мало) — подробности по нажатию на фото/название
    [row.querySelector(".price-thumb"), row.querySelector(".price-info")].forEach(function (el) {
      el.addEventListener("click", function () { openServiceModal(service, imageFile); });
    });
    actions.appendChild(makeButton("btn btn-primary btn-sm", "Записаться", function () {
      selectServiceInWidget(service.id);
    }));
    return row;
  }

  function listedServices() {
    return allServices.filter(function (s) { return isBookable(s) && !isFeatured(s); });
  }

  // Порядок внутри группы — как в GOALS (от комплекса к отдельной зоне), не по цене.
  function itemsOfGoal(goal, items) {
    return items.filter(function (s) { return goalOf(s) === goal.key; }).sort(function (a, b) {
      return goal.names.indexOf(a.name) - goal.names.indexOf(b.name);
    });
  }

  // На телефоне группы прайса свёрнуты (заголовок + «от N ₽»), вкладки скрыты — иначе
  // 20 строк растягивают страницу на несколько экранов. На десктопе группы раскрыты.
  var mobileQuery = window.matchMedia("(max-width: 760px)");

  function renderActiveTab() {
    var grid = document.getElementById("servicesGrid");
    var items = listedServices();
    var filter = mobileQuery.matches ? "all" : activeFilter; // на телефоне вкладок нет
    grid.innerHTML = "";
    var shownAny = false;
    GOALS.concat([{ key: "other", title: "Другое", names: [] }]).forEach(function (goal) {
      if (filter !== "all" && filter !== goal.key) return;
      var groupItems = itemsOfGoal(goal, items);
      if (!groupItems.length) return;
      shownAny = true;
      var parent = grid;
      if (filter === "all") {
        var group = document.createElement("details");
        group.className = "price-group";
        group.dataset.goal = goal.key;
        group.open = !mobileQuery.matches;
        var minPrice = Math.min.apply(null, groupItems.map(function (s) { return Number(s.price); }));
        group.innerHTML = '<summary class="price-group-title"><span></span><span class="price-group-from"></span></summary>';
        group.querySelector("summary span").textContent = goal.title;
        group.querySelector(".price-group-from").textContent = groupItems.length + " · от " + rub(minPrice);
        grid.appendChild(group);
        parent = group;
      }
      groupItems.forEach(function (service) {
        var row = renderServiceRow(service);
        parent.appendChild(row);
        observer.observe(row);
      });
    });
    if (!shownAny) {
      grid.innerHTML = '<div class="services-error">В этой категории остались только популярные программы — они выше.</div>';
    }
  }

  // ---------- Абонементы ----------
  // Цены курсов приходят из API (service.courses, правило — backend/src/lib/discounts.ts),
  // здесь своей формулы скидки нет. Таблицу «× 5 / × 10» по каждой услуге не выводим.
  function courseOf(service, sessions) {
    return (service.courses || []).filter(function (c) { return c.sessions === sessions; })[0];
  }

  var ABONEMENTS = [
    { title: "«Здоровая спина»", service: "Массаж спины", unit: "массажа спины",
      text: "Для сидячей работы, водителей и всех, у кого спина напрягается регулярно." },
    { title: "«Свободная шея»", service: "Массаж ШВЗ", unit: "массажа ШВЗ",
      text: "Снять зажатость в шее и плечах, особенно если день проходит за компьютером." },
    { title: "«Курс лимфодренажа»", service: "Лимфодренажный массаж, 1 зона", unit: "лимфодренажа (1 зона)",
      text: "Когда к вечеру ноги тяжёлые и отекают — курсом результат заметнее, чем от разовых визитов." },
    { title: "«Лёгкий силуэт»", service: "LPG-массаж: антицеллюлитный", unit: "LPG антицеллюлит",
      text: "Аппаратный курс для работы над силуэтом и состоянием кожи." },
    { title: "«Полное восстановление»", service: "Общий массаж тела", unit: "общего массажа",
      text: "Регулярное восстановление, тонус и глубокое расслабление." },
  ];

  function renderSubscriptions() {
    var packsBox = document.getElementById("abonementGrid");
    if (!packsBox) return;
    packsBox.innerHTML = "";

    ABONEMENTS.forEach(function (pack) {
      var svc = serviceByName(pack.service);
      var course = svc && courseOf(svc, 10);
      if (!course) return;
      var base = Number(svc.price);
      var card = document.createElement("div");
      card.className = "abonement-card reveal";
      card.innerHTML =
        "<h3></h3>" +
        '<div class="abonement-price"><span class="abonement-old"></span><span class="abonement-new"></span>' +
        "<span class=\"abonement-unit\"></span></div>" +
        "<p></p>";
      card.querySelector("h3").textContent = pack.title;
      card.querySelector(".abonement-old").textContent = rub(base * 10);
      card.querySelector(".abonement-new").textContent = rub(course.price);
      card.querySelector(".abonement-unit").textContent =
        "10 сеансов " + pack.unit + " · " + rub(course.price / 10) + " за визит";
      card.querySelector("p").textContent = pack.text;
      card.appendChild(makeButton("btn btn-primary btn-sm", "Купить курс", function () {
        selectServiceInWidget(svc.id, false, 10);
      }));
      packsBox.appendChild(card);
      observer.observe(card);
    });
  }

  // «от N ₽» в первом экране — по самой доступной услуге, которую можно забронировать отдельно
  function renderHeroFrom() {
    var el = document.getElementById("heroFrom");
    if (!el) return;
    var prices = allServices
      .filter(function (s) { return s.kind === "single" && isBookable(s); })
      .map(function (s) { return Number(s.price); });
    if (prices.length) el.textContent = "Массаж от " + rub(Math.min.apply(null, prices)) + " · запись онлайн";
  }

  function setupTabs() {
    var tabs = document.querySelectorAll("#filterTabs .tab-btn");
    tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        tabs.forEach(function (b) {
          b.classList.remove("is-active");
          b.setAttribute("aria-selected", "false");
        });
        btn.classList.add("is-active");
        btn.setAttribute("aria-selected", "true");
        activeFilter = btn.dataset.filter;
        renderActiveTab();
      });
    });
  }

  // ---------- Модалка "Подробнее" ----------
  var modal = document.getElementById("serviceModal");
  var modalClose = document.getElementById("modalClose");
  var modalPhoto = document.getElementById("modalPhoto");
  var modalTitle = document.getElementById("modalTitle");
  var modalPrice = document.getElementById("modalPrice");
  var modalDuration = document.getElementById("modalDuration");
  var modalDescription = document.getElementById("modalDescription");
  var modalBook = document.getElementById("modalBook");
  var modalServiceId = null;
  var lastFocus = null;

  function openServiceModal(service, imageFile) {
    // Через DOM, а не строкой HTML: название услуги приходит из API и не должно
    // интерпретироваться как разметка (кавычка в названии ломала бы атрибут alt).
    modalPhoto.innerHTML = "";
    if (imageFile) {
      var photo = document.createElement("img");
      photo.src = "images/services/" + imageFile;
      photo.alt = service.name;
      modalPhoto.appendChild(photo);
    }
    modalPhoto.className = "modal-photo service-photo--" + service.category;
    modalTitle.textContent = service.name;
    modalPrice.textContent = service.price + " ₽";
    modalDuration.textContent = service.durationMinutes + " мин";
    modalDescription.innerHTML = "";
    String(service.description || "Индивидуальная программа под ваш запрос.").split(/\n\s*\n/).forEach(function (part) {
      var p = document.createElement("p");
      p.textContent = part.trim();
      if (p.textContent.indexOf("⚠️") === 0) p.className = "service-warning";
      modalDescription.appendChild(p);
    });
    modalServiceId = service.id;

    lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add("modal-open");
    modalClose.focus();
  }

  function closeServiceModal() {
    modal.hidden = true;
    document.body.classList.remove("modal-open");
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  modalClose.addEventListener("click", closeServiceModal);
  modal.addEventListener("click", function (e) {
    if (e.target === modal) closeServiceModal();
  });
  document.addEventListener("keydown", function (e) {
    if (modal.hidden) return;
    if (e.key === "Escape") return closeServiceModal();
    if (e.key !== "Tab") return;
    var items = modal.querySelectorAll("button:not([disabled])");
    var first = items[0];
    var last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  modalBook.addEventListener("click", function () {
    closeServiceModal();
    if (modalServiceId != null) selectServiceInWidget(modalServiceId);
  });

  // ---------- Окно записи ----------
  // Не второй виджет, а тот же самый: на время открытия переносим .booking-widget-wrap в окно,
  // при закрытии возвращаем в блок #booking. Так у формы одно состояние и нет дублей id.
  var bookingModal = document.getElementById("bookingModal");
  var bookingModalSlot = document.getElementById("bookingModalSlot");
  var bookingModalClose = document.getElementById("bookingModalClose");
  var widgetWrap = document.querySelector(".booking-widget-wrap");
  var widgetHome = widgetWrap ? widgetWrap.parentNode : null;
  var widgetHomeNext = widgetWrap ? widgetWrap.nextSibling : null;
  var bookingLastFocus = null;

  function openBookingModal() {
    if (!widgetWrap || !bookingModal.hidden) return;
    bookingLastFocus = document.activeElement;
    widgetWrap.classList.add("is-visible");
    bookingModalSlot.appendChild(widgetWrap);
    bookingModal.hidden = false;
    document.body.classList.add("modal-open");
    document.dispatchEvent(new CustomEvent("site:booking-open"));
    var first = widgetWrap.querySelector("select");
    (first || bookingModalClose).focus();
  }

  function closeBookingModal() {
    if (bookingModal.hidden) return;
    bookingModal.hidden = true;
    document.body.classList.remove("modal-open");
    widgetHome.insertBefore(widgetWrap, widgetHomeNext);
    if (bookingLastFocus && bookingLastFocus.focus) bookingLastFocus.focus();
  }

  bookingModalClose.addEventListener("click", closeBookingModal);
  bookingModal.addEventListener("click", function (e) {
    if (e.target === bookingModal) closeBookingModal();
  });
  document.addEventListener("keydown", function (e) {
    if (bookingModal.hidden) return;
    if (e.key === "Escape") return closeBookingModal();
    if (e.key !== "Tab") return;
    var items = Array.prototype.filter.call(
      bookingModal.querySelectorAll("button, select, input, a[href]"),
      function (el) { return !el.disabled && el.offsetParent !== null; }
    );
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // Все кнопки «Записаться» со ссылкой на #booking открывают окно вместо прокрутки вниз
  document.querySelectorAll('a[href="#booking"]').forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      header.classList.remove("nav-open");
      openBookingModal();
    });
  });

  // ---------- Ссылки на фильтры из футера ----------
  document.querySelectorAll("[data-filter-link]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      var key = link.dataset.filterLink;
      var group = document.querySelector('.price-group[data-goal="' + key + '"]');
      if (mobileQuery.matches && group) {
        group.open = true;
        group.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      var tab = document.querySelector('#filterTabs [data-filter="' + key + '"]');
      if (tab) tab.click();
      document.getElementById("services").scrollIntoView({ behavior: "smooth" });
    });
  });

  // ---------- FAQ-аккордеон ----------
  document.querySelectorAll(".faq-question").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var item = btn.closest(".faq-item");
      var isOpen = item.classList.contains("is-open");
      document.querySelectorAll(".faq-item.is-open").forEach(function (openItem) {
        openItem.classList.remove("is-open");
        openItem.querySelector(".faq-question").setAttribute("aria-expanded", "false");
      });
      if (!isOpen) {
        item.classList.add("is-open");
        btn.setAttribute("aria-expanded", "true");
      }
    });
  });

  // inline=true — выбор из «Быстрого выбора», который уже стоит рядом с формой: окно не открываем.
  // sessions — сразу выбрать курс (5/10) вместо разового сеанса.
  function selectServiceInWidget(serviceId, inline, sessions) {
    var widgetRoot = document.querySelector("[data-slotguard-widget]");
    if (!inline) openBookingModal();
    if (widgetRoot && widgetRoot.sgWidget) {
      var instance = widgetRoot.sgWidget;
      var trySelect = function () {
        var hasOption = Array.from(instance.serviceSelect.options).some(function (o) {
          return o.value === String(serviceId);
        });
        if (hasOption) {
          instance.serviceSelect.value = String(serviceId);
          instance.setCourse(sessions || 1);
          instance.loadSlots();
        } else {
          setTimeout(trySelect, 150);
        }
      };
      trySelect();
    }
  }

  // Прячет вкладки, для которых сейчас нет ни одной активной услуги — вместо пустой сетки
  // под кликом. Если активная вкладка спряталась, переключаемся на "Все".
  function updateTabVisibility() {
    var tabs = document.querySelectorAll("#filterTabs .tab-btn");
    var activeHidden = false;
    tabs.forEach(function (btn) {
      var key = btn.dataset.filter;
      var hasItems = key === "all" || listedServices().some(function (s) { return goalOf(s) === key; });
      btn.style.display = hasItems ? "" : "none";
      if (!hasItems && btn.classList.contains("is-active")) activeHidden = true;
    });
    if (activeHidden) {
      var allTab = document.querySelector('#filterTabs [data-filter="all"]');
      if (allTab) allTab.click();
    }
  }

  function loadServices() {
    var grid = document.getElementById("servicesGrid");
    var widgetRoot = document.querySelector("[data-slotguard-widget]");
    var apiBase = widgetRoot ? widgetRoot.dataset.apiBase : null;
    var apiKey = widgetRoot ? widgetRoot.dataset.apiKey : null;
    if (!apiBase || !apiKey) return;

    fetch(apiBase + "/services", { headers: { "X-Api-Key": apiKey } })
      .then(function (res) {
        if (!res.ok) throw new Error("Request failed");
        return res.json();
      })
      .then(function (services) {
        if (!services.length) {
          document.getElementById("featuredGrid").innerHTML = "";
          grid.innerHTML = '<div class="services-error">Пока нет доступных услуг.</div>';
          return;
        }
        allServices = services;
        renderFeatured();
        renderSubscriptions();
        renderHeroFrom();
        updateTabVisibility();
        renderActiveTab();
      })
      .catch(function () {
        document.getElementById("featuredGrid").innerHTML = "";
        grid.innerHTML = '<div class="services-error">Не удалось загрузить услуги. Обновите страницу позже.</div>';
      });
  }

  setupTabs();
  loadServices();
})();

// Плавающая кнопка «Записаться» на телефоне: не показываем на первом экране (там своя кнопка),
// у виджета записи и в футере.
(function () {
  var cta = document.getElementById("stickyCta");
  if (!cta || !("IntersectionObserver" in window)) return;
  var busy = { hero: false, booking: false, footer: false };
  function update() {
    cta.classList.toggle("is-hidden", busy.hero || busy.booking || busy.footer);
  }
  [["hero", ".hero"], ["booking", "#booking"], ["footer", ".site-footer"]].forEach(function (pair) {
    var target = document.querySelector(pair[1]);
    if (!target) return;
    new IntersectionObserver(function (entries) {
      busy[pair[0]] = entries[0].isIntersecting;
      update();
    }, { threshold: pair[0] === "hero" ? 0.35 : 0 }).observe(target);
  });
})();

// Яндекс Карта — только по нажатию «Показать карту»: до согласия посетителя сторонний сервис
// не получает его IP-адрес и не ставит cookie (см. раздел 6 Политики).
(function () {
  var box = document.getElementById("mapPlaceholder");
  var btn = document.getElementById("mapLoadBtn");
  if (!box || !btn) return;
  btn.addEventListener("click", function () {
    // Карта Яндекса рисуется несколько секунд, а iframe до этого прозрачный. Поэтому блок
    // с «Загружаем карту…» остаётся на месте, а карта ложится поверх и закрывает его, когда
    // готова. Если карту заблокировали, остаётся подсказка открыть адрес в Яндекс Картах.
    btn.disabled = true;
    btn.textContent = "Загружаем карту…";
    box.querySelector(".map-placeholder-note").textContent =
      "Если карта не появилась, откройте адрес в Яндекс Картах кнопкой ниже.";
    var frame = document.createElement("iframe");
    frame.className = "map-frame map-frame--overlay";
    frame.src = box.dataset.mapSrc;
    frame.title = "Массажный кабинет «Ла Ви» на карте: Арзамас, Комсомольский бульвар, 8Б";
    frame.setAttribute("allowfullscreen", "");
    box.parentNode.insertBefore(frame, box);
  });
})();
