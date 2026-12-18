import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import catalog from "../backend/dist/content/catalog.js";
import content from "../backend/dist/content/siteContent.js";
fs.mkdirSync("legal-shots", { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const stamp = "2026-12-18T07:10:00Z";
const data = {
  total: 1,
  given: 1,
  requests: 1,
  withdrawn: 0,
  waiting: 1,
  clients: [{ id: 7, phone: "•••0000", createdAt: stamp }],
  history: [
    {
      id: 1,
      clientId: 7,
      kind: "processing",
      version: "consent-1",
      channel: "site",
      at: stamp,
      status: "given",
    },
  ],
  queue: [{ id: 1, clientId: 7, type: "access", received: stamp, status: "new" }],
  manual: [],
  limits: { hours: [24, 2], historyDays: 1095, cancelledDays: 365, reminders: true },
  expired: { clients: 0, cancelled: 0, audit: 0, notices: 0 },
  logs: [],
  docs: [
    { id: "consent-1", sha256: "f".repeat(64), content: "Synthetic", status: "published", published: stamp },
  ],
  policy: { browserRestricted: true },
  backup: { state: "ok" },
  notices: [],
  reviews: [],
};
try {
  for (const width of [320,375,430,768,1024,1440,390]) {
    const p = await browser.newPage({
      viewport: { width, height: width === 1440 ? 960 : 844 },
      timezoneId: "Europe/Moscow",
      locale: "ru-RU",
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(5000);
    let errors = [],
      external = [],
      sent,
      compat = false;
    p.on("pageerror", (e) => errors.push(e.message));
    await p.route("**/*", (route) => {
      const u = new URL(route.request().url()),
        path = u.pathname;
      if (!["example.invalid", "admin.invalid"].includes(u.hostname)) {
        external.push(u.hostname);
        return route.abort();
      }
      if (u.hostname === "admin.invalid") {
        if (path.startsWith("/api/"))
          return route.fulfill({ json: path.endsWith("session") ? { authenticated: true } : data });
        return route.fulfill({ path: "admin/dist" + (path.startsWith("/assets/") ? path : "/index.html") });
      }
      if (path === "/api/browser-policy")
        return route.fulfill({ json: { maps: compat, analytics: compat, captcha: false } });
      if (path === "/api/services")
        return route.fulfill({
          json: catalog.CATALOG.map((s, i) => ({
            ...s,
            id: i + 1,
            courses: [],
            bookable: !content.NOT_BOOKABLE.includes(s.name),
          })),
        });
      if (path === "/api/catalog-layout") return route.fulfill({ json: content.catalogLayout() });
      if (path === "/api/slots") return route.fulfill({ json: [{ startAt: "2031-02-04T06:00:00Z" }] });
      if (path === "/api/reviews")
        return route.fulfill({
          json: [{ text: "Тестовый пример отображения. Не отзыв клиента.", source: "VK", date: stamp }],
        });
      if (path === "/api/csrf-token") return route.fulfill({ json: { csrf_token: "synthetic" } });
      if (path === "/api/bookings") {
        sent = route.request().postDataJSON();
        return route.fulfill({ json: { id: 123 } });
      }
      const f = "site" + (path === "/" ? "/index.html" : path);
      if (path === "/config.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: 'const r=document.querySelector("[data-slotguard-widget]");r.dataset.apiKey="synthetic";r.dataset.apiBase="/api";window.SITE_CONFIG={metrikaId:123}',
        });
      if (f.endsWith(".html") && fs.existsSync(f)) {
        const html=fs.readFileSync(f,"utf8")
          .replace(/Шорников Никита Евгеньевич/g,"Тестовый оператор")
          .replace(/ИНН \d+/g,"ИНН —")
          .replace(/grouli123@yandex.ru/gi,"demo@example.invalid")
          .replace(/\+7 \(953\) 550-47-30/g,"+7 (000) 000-00-00");
        return route.fulfill({contentType:"text/html; charset=utf-8",body:html});
      }
      return fs.existsSync(f) ? route.fulfill({ path: f }) : route.abort();
    });
    async function shot(name, sel) {
      if (sel)
        await p
          .locator(sel)
          .first()
          .evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
      await p.evaluate(() => document.fonts.ready);
      await p.waitForTimeout(180);
      let w = await p.evaluate(() => document.documentElement.scrollWidth);
      assert.equal(w, width, name + " overflow " + w);
      if ([390,1440].includes(width)) await p.screenshot({ path: "legal-shots/" + name + "-" + width + ".png" });
      assert.deepEqual(errors, []);
    }
    const site = "https://example.invalid/";
    await p.goto(site);
    await p.locator(".sg-slot-btn").first().waitFor({ state: "attached" });
    await shot("home");
    await p.locator(".sg-slot-btn").first().click();
    await shot("booking", ".sg-slot-btn");
    assert.equal(await p.locator("#sg-consent").isChecked(), false);
    await p.getByPlaceholder("Ваше имя").fill("Тест");
    await p.locator("input[type=tel]").first().fill("9000000000");
    await p.getByPlaceholder("Введите код приглашения").fill("LAVI-0011223344556677");
    await shot("code", "#sg-consent");
    await p.locator(".sg-submit").click();
    assert.ok(!sent);
    await p.locator("#sg-consent").check();
    await p.locator(".sg-submit").click();
    await p.waitForTimeout(300);
    assert.equal(sent?.consent_version, "consent-1");
    assert.equal(sent.referral_code, "LAVI-0011223344556677");
    assert.ok(!sent.referrer_phone);
    await shot("reviews", "#reviews");
    for (const doc of ["consent", "privacy", "rules", "memo", "cookies"]) {
      await p.goto(site + doc + ".html");
      await shot(doc);
    }
    assert.deepEqual(external, []);
    compat = true;
    await p.goto(site);
    await shot("banner", "#cookieBanner");
    assert.deepEqual(external, []);
    await p.locator("[data-consent=declined]").click();
    await p.locator("[data-cookie-settings]").click();
    await shot("settings", "#cookieBanner");
    await p.locator("[data-consent=accepted]").click();
    await p.waitForTimeout(300);
    assert.deepEqual(external, ["mc.yandex.ru"]);
    await p.locator("[data-cookie-settings]").click();
    await p.locator("[data-consent=declined]").click();
    await p.waitForTimeout(180);
    assert.deepEqual(external, ["mc.yandex.ru"]);
    await p.locator("#mapLoadBtn").click();
    await p.locator("iframe.map-frame").waitFor({state:"attached"});
    assert.equal(external.at(-1),"yandex.ru");
    await p.goto("https://admin.invalid/privacy");
    await p.locator(".pd article").first().waitFor();
    for (const [i, n] of [
      "overview",
      "history",
      "requests",
      "retention",
      "documents",
      "notice",
      "editor",
    ].entries()) {
      await p.locator(".pd-tabs").first().locator("button").nth(i).click();
      await shot(n, i > 0 ? ".pd article:last-child" : ".pd");
    }
    console.log("OK", width);
    await p.close();
  }
} finally {
  await browser.close();
}
