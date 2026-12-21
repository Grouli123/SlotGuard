import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import catalog from "../backend/dist/content/catalog.js";
import content from "../backend/dist/content/siteContent.js";
fs.mkdirSync("legal-shots", { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
});
// All requests (including the public origin) are intercepted. No route.continue().
const configScript=fs.readFileSync("site/config.js","utf8");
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
      version: "consent-2",
      channel: "site",
      at: stamp,
      status: "given",
    },
  ],
  queue: [
    { id: 1, clientId: 7, type: "access", received: stamp, status: "new" },
  ],
  manual: [],
  limits: {
    hours: [24, 2],
    historyDays: 1095,
    cancelledDays: 365,
    reminders: true,
  },
  expired: { clients: 0, cancelled: 0, audit: 0, notices: 0 },
  logs: [],
  docs: [
    {
      id: "consent-2",
      sha256: "f".repeat(64),
      content: "Synthetic",
      status: "published",
      published: stamp,
    },
  ],
  policy: { browserRestricted: true },
  backup: { state: "ok" },
  notices: [],
  reviews: [],
};
try {
  for (const width of [390, 1440, 320, 375, 430, 768, 1024]) {
    const p = await browser.newPage({
      viewport: { width, height: width === 1440 ? 960 : 844 },
      serviceWorkers:"block",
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
      if (!["lavie-massage.ru", "admin.invalid"].includes(u.hostname)) {
        external.push(u.hostname);
        return route.abort();
      }
      if (u.hostname === "admin.invalid") {
        if (path.startsWith("/api/"))
          return route.fulfill({
            json: path.endsWith("session") ? { authenticated: true } : data,
          });
        return route.fulfill({
          path:
            "admin/dist" + (path.startsWith("/assets/") ? path : "/index.html"),
        });
      }
      if (path === "/api/browser-policy")
        return route.fulfill({
          json: { maps: compat, analytics: compat, captcha: false },
        });
      if (path === "/api/services")
        return route.fulfill({
          json: catalog.CATALOG.map((s, i) => ({
            ...s,
            id: i + 1,
            courses: [],
            bookable: !content.NOT_BOOKABLE.includes(s.name),
          })),
        });
      if (path === "/api/catalog-layout")
        return route.fulfill({ json: content.catalogLayout() });
      if (path === "/api/slots")
        return route.fulfill({ json: [{ startAt: "2031-02-04T06:00:00Z" }] });
      if (path === "/api/reviews")
        return route.fulfill({
          json: [
            {
              text: "Тестовый пример отображения. Не отзыв клиента.",
              source: "VK",
              date: stamp,
            },
          ],
        });
      if (path === "/api/csrf-token")
        return route.fulfill({ json: { csrf_token: "synthetic" } });
      if (path === "/api/bookings") {
        sent = route.request().postDataJSON();
        return route.fulfill({ json: { id: 123 } });
      }
      const f = "site" + (path === "/" ? "/index.html" : path);
      if (path === "/config.js")
        return route.fulfill({
          contentType: "text/javascript",
          body: configScript,
        });
      if (f.endsWith(".html") && fs.existsSync(f)) {
        const html = fs
          .readFileSync(f, "utf8")
          .replace(/Шорников Никита Евгеньевич/g, "Тестовый оператор")
          .replace(/ИНН \d+/g, "ИНН —")
          .replace(/grouli123@yandex.ru/gi, "demo@example.invalid")
          .replace(/\+7 \(953\) 550-47-30/g, "+7 (000) 000-00-00");
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: html,
        });
      }
      return fs.existsSync(f) ? route.fulfill({ path: f }) : route.abort();
    });
    async function shot(name, sel) {
      if (sel)
        await p
          .locator(sel)
          .first()
          .evaluate((n) =>
            n.scrollIntoView({ block: "center", behavior: "instant" }),
          );
      await p.evaluate(() => document.fonts.ready);
      await p.waitForTimeout(180);
      let w = await p.evaluate(() => document.documentElement.scrollWidth);
      assert.equal(w, width, name + " overflow " + w);
      if ([390, 1440].includes(width))
        await p.screenshot({
          path: "legal-shots/" + name + "-" + width + ".png",
        });
      assert.deepEqual(errors, []);
    }
    const site = "https://lavie-massage.ru/";
    await p.goto(site);
    await p.locator(".sg-slot-btn").first().waitFor({ state: "attached" });
    await shot("home");
    await p.locator(".sg-slot-btn").first().click();
    await shot("booking", ".sg-slot-btn");
    assert.equal(await p.locator("#sg-consent").isChecked(), false);
    await p.getByPlaceholder("Ваше имя").fill("Тест");
    await p.locator("input[type=tel]").first().fill("9000000000");
    await p
      .getByPlaceholder("Введите код приглашения")
      .fill("LAVI-0011223344556677");
    await shot("code", "#sg-consent");
    await p.locator(".sg-submit").click();
    assert.ok(!sent);
    await p.locator("#sg-consent").check();
    await p.locator(".sg-submit").click();
    await p.waitForTimeout(300);
    assert.equal(sent?.consent_version, "consent-2");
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
    await p.locator("iframe.map-frame").waitFor({ state: "attached" });
    assert.equal(external.at(-1), "yandex.ru");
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
    if ([390, 1440].includes(width)) {
      const sample = {
        code: "LAVI-0011223344556677",
        available: 2,
        pending: 1,
        used: 1,
        granted: 3,
        visits: 3,
        invited: 4,
      };
      const ticket = "ABCDEF112233445566778899";
      const logs = [],
        calls = [];
      let rejectBooking = true, attempts = 0;
      p.on("request", (r) => {
        const url = new URL(r.url());
        if (
          url.hostname !== "lavie-massage.ru" &&
          url.hostname !== "admin.invalid"
        )
          logs.push([r.url(), r.headers(), r.postData()]);
        if (!url.pathname.startsWith("/api/"))
          assert.ok(!r.headers().referer?.includes("LAVI-"));
      });
      await p.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (t) => (window.copied = t) },
        });
        Object.defineProperty(navigator, "share", {
          value: async (d) => (window.shared = d),
        });
        window.confirm = () => true;
      });
      await p.route("**/*", async (route) => {
        const u = new URL(route.request().url()),
          path = u.pathname;
        const js = (body) =>
          route.fulfill({ contentType: "text/javascript", body });
        if (u.hostname === "mc.yandex.ru") {
          if (path.endsWith("tag.js"))
            return js(`
            try{parent.document.body;throw Error("accessible")}catch(e){if(e.name!=="SecurityError")throw e}
            const hit=(...args)=>fetch("https://mc.yandex.ru/check",{method:"POST",body:JSON.stringify(args),mode:"no-cors"});
            (window.ym.a||[]).forEach(args=>hit(...args));window.ym=hit;`);
          calls.push(JSON.parse(route.request().postData()));
          return route.fulfill({ status: 200, body: "ok" });
        }
        if (u.hostname === "captcha.lavie-massage.ru"){
          assert.ok(["/captcha-frame.html","/captcha-frame.js"].includes(path));
          return route.fulfill({path:"site"+path,headers:{"Content-Security-Policy":"frame-ancestors https://lavie-massage.ru; object-src 'none'; base-uri 'none'"}});
        }
        if (u.hostname === "smartcaptcha.cloud.yandex.ru"){
          assert.equal(u.searchParams.get("onload"),"initCaptcha");
          if(++attempts===1)return js("/* stalled provider */");
          if(attempts===2)return route.abort();
          return js(`try{parent.document.body;throw Error("accessible")}catch(e){if(e.name!=="SecurityError")throw e}
            if(self.origin!=="https://captcha.lavie-massage.ru")throw Error("opaque");
            const events={};
            window.smartCaptcha={render(id,o){window.pass=()=>o.callback("dummy-captcha");return 1},
              subscribe(i,n,f){events[n]=f},destroy(){}};
            window.fire=n=>events[n]();initCaptcha();
            if(${attempts}>5)pass();`);
        }
        if (path === "/api/browser-policy")
          return route.fulfill({
            json: { analytics: true, maps: false, captcha: true },
          });
        if (path === "/config.js")
          return js(
            configScript.replace('var CAPTCHA_SITE_KEY = "";','var CAPTCHA_SITE_KEY = "ysc1_demo";'),
          );
        if (path === "/api/invitation") {
          const body=route.request().postDataJSON();
          if(body.action==="leave"){
            assert.deepEqual(body,{ticket,action:"leave",confirmed:true});
            return route.fulfill({json:{withdrawn:true}});
          }
          assert.deepEqual(body,body.action?{ticket,action:"join",accepted:true,version:"referral-consent-1"}:{ticket});
          return route.fulfill({ json: sample });
        }
        if (path === "/api/bookings") {
          const b = route.request().postDataJSON();
          assert.equal(b.referral_code, sample.code);
          assert.equal(b.captcha_token, "dummy-captcha");
          return rejectBooking
            ? route.fulfill({ status: 409, json: { error: "Занято" } })
            : route.fulfill({
                json: { id: 12345, referral: { message: "Код принят." } },
              });
        }
        if (path === "/api/admin/privacy/code")
          return route.fulfill({ json: { ...sample, ticket, membership:{status:"Участвует",codeState:"Активен",history:[{status:"given",at:stamp,version:"referral-consent-1",channel:"site",action:"ticket_checkbox_submit"}]} } });
        return route.fallback();
      });
      const pending={id:81,clientId:7,client:{name:"Тест",phone:"0000"},channel:"max",status:"pending_confirmation",startAt:stamp};
      let confirmed=false;
      await p.route("**/api/admin/bookings**",route=>{
        const req=route.request();
        if(req.method()==="POST"){
          assert.deepEqual(req.postDataJSON(),{verified:true});
          confirmed=true;
          return route.fulfill({json:{...pending,status:"confirmed"}});
        }
        return route.fulfill({json:confirmed?[]:[pending]});
      });
      const back=p.url();
      await p.goto("https://admin.invalid/requests");
      const check=p.locator(".sg-verify input");
      await check.waitFor();
      assert.equal(await check.isChecked(),false);
      await check.check();
      await shot("verify-operator",".sg-verify");
      await p.getByText("Подтвердить",{exact:true}).click();
      await p.locator("div.pd-invite").first().waitFor();
      assert.ok(confirmed);
      await p.goto(back);
      data.referrals = sample;
      await p.locator("button").filter({ hasText: "Обзор" }).first().click();
      await p.reload();
      await p.locator(".pd-results button").first().click();
      await p.locator(".sg-access > button").click();
      await p.getByText("Выдать ключ для сайта").click();
      await p.locator("div.pd-invite").first().waitFor();
      await shot("friends-admin", ".sg-access");
      await p.getByText("Копировать приглашение").click();
      assert.ok(!(await p.evaluate(() => window.copied)).includes(ticket));
      assert.equal(calls.length, 0);
      await p.goto(
        site +
          "?utm_source=yandex&utm_medium=cpc&utm_campaign=studio&private=SECRET_998&utm_content=HELLO#invite=" +
          sample.code,
        { referer: "https://yandex.ru/search/?text=SECRET_998" },
      );
      const code = p.getByPlaceholder("Введите код приглашения");
      await p.waitForFunction(() =>
        document
          .querySelector("[data-slotguard-widget]")
          ?.sgWidget?.referrerInput.value.startsWith("LAVI-"),
      );
      assert.equal(p.url(), site);
      assert.equal(await code.inputValue(), sample.code);
      assert.equal(logs.length, 0);
      await p.locator("[data-cookie-settings]").click();
      await p.locator("[data-consent=accepted]").click();
      await p.waitForTimeout(300);
      assert.equal(calls.filter((c) => c[1] === "hit").length, 1);
      const hit = calls.find((c) => c[1] === "hit");
      assert.equal(
        hit[2],
        site + "?utm_source=yandex&utm_medium=cpc&utm_campaign=studio",
      );
      assert.equal(hit[3].referer, "https://yandex.ru/");
      assert.ok(logs.some(([url])=>url==="https://mc.yandex.ru/metrika/tag.js?id=115210334"));
      assert.ok(calls.every(c=>c[0]===115210334));
      const init=calls.find(c=>c[1]==="init")[2];
      for(const key of ["webvisor","clickmap","trackLinks","trackHash","ecommerce","sendTitle"])assert.equal(init[key],false);
      await p.locator("#servicesGrid").evaluate(e=>e.scrollIntoView({behavior:"instant"}));
      await p.waitForTimeout(140);
      await p.locator("#getInvite").click();
      await p.locator("#accessKey").fill(ticket);
      await p.locator("#inviteForm button").click();
      await p.locator("#myCode").waitFor();
      await shot("friends-site", "#friends");
      await p.locator("#copyCode").click();
      await p.locator("#shareCode").click();
      assert.equal(await p.evaluate(() => window.copied), sample.code);
      assert.ok(
        (await p.evaluate(() => window.shared.url)).endsWith(sample.code),
      );
      await p.evaluate(() => {
        for (const href of [
          "https://vk.com/mock",
          "https://t.me/mock",
          "https://max.ru/mock",
          "tel:+70000000000",
        ]) {
          const a = document.createElement("a");
          a.href = href;
          a.onclick = (e) => e.preventDefault();
          document.body.append(a);
          a.click();
          a.remove();
        }
      });
      await p.evaluate(()=>{
        const original=window.setTimeout;
        window.setTimeout=(fn,ms,...args)=>original(fn,ms===20000?600:ms,...args);
      });
      await p.locator(".sg-slot-btn").first().click();
      const retry=p.getByText("Загрузить проверку заново",{exact:true});
      const name=p.getByPlaceholder("Ваше имя");
      await name.fill("ДемоТест");
      const area=p.locator(".sg-captcha");
      await area.getByText(/Проверка не отвечает/).waitFor();
      await retry.click();
      for(const event of ["network-error","javascript-error","token-expired"]){
        await area.getByText(/Не удалось|Срок проверки/).waitFor();
        await retry.click();
        await area.getByText("Подтвердите, что вы не робот",{exact:true}).waitFor();
        assert.equal(await area.locator("iframe").count(),1);
        const child=p.frames().find(f=>f.url().startsWith("https://captcha.lavie-massage.ru/"));
        assert.ok(await child.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
        if(event==="token-expired"){
          await child.evaluate(()=>fire("challenge-visible"));
          await area.getByText("Выполните дополнительное задание").waitFor();
          await child.evaluate(()=>{fire("challenge-hidden");pass()});
          await area.getByText("Проверка пройдена").waitFor();
        }
        await child.evaluate(e=>fire(e),event);
        await area.getByText(/Не удалось|Срок проверки/).waitFor();
        assert.equal(await p.evaluate(()=>document.querySelector("[data-slotguard-widget]").sgWidget.captchaToken),"");
        assert.equal(await name.inputValue(),"ДемоТест");
        assert.equal(await code.inputValue(),sample.code);
      }
      await retry.click();

      await p.waitForFunction(
        () =>
          document.querySelector("[data-slotguard-widget]").sgWidget
            .captchaToken,
      );
      await p.getByPlaceholder("Ваше имя").fill("ДемоТест");
      await p.locator("input[type=tel]").first().fill("9000000000");
      await code.fill("");
      await code.fill(sample.code);
      await p.locator("#sg-consent").check();
      await p.locator(".sg-submit").click();
      await p.waitForTimeout(300);
      assert.ok(!calls.some((c) => c[2] === "booking_success"));
      rejectBooking = false;
      await p.waitForFunction(
        () =>
          !!document.querySelector("[data-slotguard-widget]").sgWidget
            .captchaToken,
      );
      await p.locator(".sg-submit").click();
      await p.waitForTimeout(350);
      await p.locator(".invite-offer button").first().click();
      assert.ok(await p.locator("#bookingModal").isHidden());
      assert.ok(await p.locator("#decideInvite").isDisabled());
      await p.locator("#cancelInvite").click();
      assert.ok(calls.filter(c=>c[1]==="reachGoal").every(c=>c.length===3));
      const goals = calls.filter((c) => c[1] === "reachGoal").map((c) => c[2]);
      assert.deepEqual(
        goals.sort(),
        "booking_open booking_start service_selected slot_selected booking_success price_view contact_click max_click vk_click telegram_click phone_click referral_view referral_share"
          .split(" ")
          .sort(),
      );
      const network = decodeURIComponent(JSON.stringify(logs));
      for (const value of [
        sample.code,
        ticket,
        "9000000000",
        "ДемоТест",
        "SECRET_998",
        "dummy-captcha",
        "2031-02-04",
        "12345",
        "HELLO",
      ])
        assert.ok(!network.includes(value), value);
      await p.locator("[data-cookie-settings]").click();
      await p.locator("[data-consent=declined]").click();
      const n = logs.length;
      await p.evaluate(() => document.dispatchEvent(new Event("site:shared")));
      await p.waitForTimeout(200);
      assert.equal(logs.length, n);
      await p.reload();
      await p.waitForTimeout(220);
      assert.equal(logs.length,n);
      assert.equal(await p.locator('iframe[src="/measure.html"]').count(), 0);
      await p.locator("[data-cookie-settings]").click();
      await p.locator("[data-consent=accepted]").click();
      await p.waitForTimeout(250);
      assert.equal(calls.filter((c) => c[1] === "hit").length, 2);
      await p.route("https://mc.yandex.ru/**",r=>r.abort());
      await p.goto(site+"?utm_source=SECRET_998&phone=9000000000#friends");
      await p.locator("#joinInvite").click();
      assert.equal(await p.locator("#inviteAccept").isChecked(),false);
      assert.ok(await p.locator("#decideInvite").isDisabled());
      await p.locator("#cancelInvite").click();
      await p.locator("#joinInvite").click();
      await p.locator("#inviteAccept").check();
      await p.keyboard.press("Escape");
      await p.locator("#joinInvite").click();
      assert.equal(await p.locator("#inviteAccept").isChecked(),false);
      await p.locator("#inviteAccept").check();
      await p.locator("#decisionKey").fill(ticket);
      await p.locator("#decideInvite").click();
      await p.locator("#myCode").waitFor();
      await p.locator("#leaveInvite").click();
      await p.locator("#decisionKey").fill(ticket);
      await p.locator("#decideInvite").click();
      await p.getByText("Участие прекращено",{exact:false}).first().waitFor();
      assert.equal(await p.locator("#myCode").textContent(),"");
      await p.locator("#getInvite").click();
      await p.locator("#getInvite").click();
      await p.locator("#accessKey").fill(ticket);
      await p.locator("#inviteForm button").click();
      await p.locator("#myCode").waitFor();
      assert.equal(await p.locator("#myCode").textContent(),sample.code);
      assert.equal(await p.evaluate(()=>window.lavieSource.tags),"");
      assert.deepEqual(errors, []);
      console.log("OK referral, isolated frames, 13 active goals and consent", width);
    }
    console.log("OK", width);
    await p.close();
  }
} finally {
  await browser.close();
}
