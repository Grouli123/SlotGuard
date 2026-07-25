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

  function renderServiceCard(service, index) {
    var icon = SERVICE_ICONS[index % SERVICE_ICONS.length];
    var card = document.createElement("div");
    card.className = "service-card reveal";
    card.innerHTML =
      '<div class="service-icon">' + icon + "</div>" +
      "<h3></h3>" +
      "<p></p>" +
      '<div class="service-meta">' +
      '<div><div class="service-price"></div><div class="service-duration"></div></div>' +
      '<button class="service-cta" type="button">Записаться →</button>' +
      "</div>";
    card.querySelector("h3").textContent = service.name;
    card.querySelector("p").textContent = service.description || "Индивидуальная программа под ваш запрос.";
    card.querySelector(".service-price").textContent = service.price + " ₽";
    card.querySelector(".service-duration").textContent = service.durationMinutes + " минут";
    card.querySelector(".service-cta").addEventListener("click", function () {
      selectServiceInWidget(service.id);
    });
    return card;
  }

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
        grid.innerHTML = "";
        if (!services.length) {
          grid.innerHTML = '<div class="services-error">Пока нет доступных услуг.</div>';
          return;
        }
        services.forEach(function (service, i) {
          var card = renderServiceCard(service, i);
          grid.appendChild(card);
          observer.observe(card);
        });
      })
      .catch(function () {
        grid.innerHTML = '<div class="services-error">Не удалось загрузить услуги. Обновите страницу позже.</div>';
      });
  }

  loadServices();
})();
