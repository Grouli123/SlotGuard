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

  var SERVICE_ICONS = ["💆", "💧", "🌸", "🪷", "🌿", "✨"];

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
    // Аппаратные (LPG) сейчас отключены и фото под них пока нет — при включении
    // используется резервная SVG-заглушка ниже, пока не появятся реальные фото.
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

  var allServices = [];
  var activeFilter = "all";

  function filterKey(service) {
    return service.category + "-" + service.kind;
  }

  function renderServiceCard(service, index) {
    var icon = SERVICE_ICONS[index % SERVICE_ICONS.length];
    var imageFile = SERVICE_IMAGES[service.name];
    var photoInner = imageFile
      ? '<img src="images/services/' + imageFile + '" alt="' + service.name + '">'
      : (PHOTO_BAND_SVG[service.category] || PHOTO_BAND_SVG.manual) +
        '<span class="service-photo-emoji">' + icon + "</span>";
    var card = document.createElement("div");
    card.className = "service-card reveal" + (service.kind === "complex" ? " is-complex" : "");
    card.innerHTML =
      '<div class="service-photo service-photo--' + service.category + '">' +
      photoInner +
      "</div>" +
      (service.kind === "complex" ? '<div class="service-badge">Комплекс</div>' : "") +
      "<h3></h3>" +
      "<p></p>" +
      '<div class="service-meta">' +
      '<div><div class="service-price"></div><div class="service-duration"></div></div>' +
      '<button class="service-more" type="button">Подробнее</button>' +
      "</div>";
    card.querySelector("h3").textContent = service.name;
    card.querySelector("p").textContent = service.description || "Индивидуальная программа под ваш запрос.";
    card.querySelector(".service-price").textContent = "от " + service.price + " ₽";
    card.querySelector(".service-duration").textContent = service.durationMinutes + " минут";
    card.querySelector(".service-more").addEventListener("click", function () {
      openServiceModal(service, imageFile);
    });
    return card;
  }

  function renderActiveTab() {
    var grid = document.getElementById("servicesGrid");
    var items = activeFilter === "all"
      ? allServices
      : allServices.filter(function (s) { return filterKey(s) === activeFilter; });

    grid.innerHTML = "";
    if (!items.length) {
      grid.innerHTML = '<div class="services-error">В этой категории пока нет позиций.</div>';
      return;
    }
    items.forEach(function (service, i) {
      var card = renderServiceCard(service, i);
      grid.appendChild(card);
      observer.observe(card);
    });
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

  function openServiceModal(service, imageFile) {
    modalPhoto.innerHTML = imageFile
      ? '<img src="images/services/' + imageFile + '" alt="' + service.name + '">'
      : "";
    modalPhoto.className = "modal-photo service-photo--" + service.category;
    modalTitle.textContent = service.name;
    modalPrice.textContent = service.price + " ₽";
    modalDuration.textContent = service.durationMinutes + " мин";
    modalDescription.textContent = service.description || "Индивидуальная программа под ваш запрос.";
    modalServiceId = service.id;

    modal.hidden = false;
    document.body.classList.add("modal-open");
  }

  function closeServiceModal() {
    modal.hidden = true;
    document.body.classList.remove("modal-open");
  }

  modalClose.addEventListener("click", closeServiceModal);
  modal.addEventListener("click", function (e) {
    if (e.target === modal) closeServiceModal();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !modal.hidden) closeServiceModal();
  });
  modalBook.addEventListener("click", function () {
    closeServiceModal();
    if (modalServiceId != null) selectServiceInWidget(modalServiceId);
  });

  // ---------- Ссылки на фильтры из футера ----------
  document.querySelectorAll("[data-filter-link]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      var key = link.dataset.filterLink;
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

  function selectServiceInWidget(serviceId) {
    var widgetRoot = document.querySelector("[data-slotguard-widget]");
    document.getElementById("booking").scrollIntoView({ behavior: "smooth" });
    if (widgetRoot && widgetRoot.sgWidget) {
      var instance = widgetRoot.sgWidget;
      var trySelect = function () {
        var hasOption = Array.from(instance.serviceSelect.options).some(function (o) {
          return o.value === String(serviceId);
        });
        if (hasOption) {
          instance.serviceSelect.value = String(serviceId);
          instance.loadSlots();
        } else {
          setTimeout(trySelect, 150);
        }
      };
      trySelect();
    }
  }

  // Прячет вкладки, для которых сейчас нет ни одной активной услуги (напр. весь аппаратный
  // раздел временно отключён) — вместо пустой сетки под кликом. Если активная вкладка
  // спряталась, переключаемся на "Все".
  function updateTabVisibility() {
    var tabs = document.querySelectorAll("#filterTabs .tab-btn");
    var activeHidden = false;
    tabs.forEach(function (btn) {
      var key = btn.dataset.filter;
      var hasItems = key === "all" || allServices.some(function (s) { return filterKey(s) === key; });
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
          grid.innerHTML = '<div class="services-error">Пока нет доступных услуг.</div>';
          return;
        }
        allServices = services;
        updateTabVisibility();
        renderActiveTab();
      })
      .catch(function () {
        grid.innerHTML = '<div class="services-error">Не удалось загрузить услуги. Обновите страницу позже.</div>';
      });
  }

  setupTabs();
  loadServices();
})();
