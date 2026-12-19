import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { publicPages, reply, runInfo } from "../src/bots/clientBot";
import { CATALOG } from "../src/content/catalog";
import { NOT_BOOKABLE } from "../src/content/siteContent";

const contacts = {
  address: "Тестовый адрес",
  hours: "09–18",
  phone: "Тестовый номер",
  email: "test@example.invalid",
};
const pages = publicPages([{ name: "Пример", price: 1234, durationMinutes: 45 }], contacts);
const chat = { type: "private", id: 123456 };
const from = { id: chat.id, is_bot: false, first_name: "PRIVATE_MARKER" };
const message = { chat, from, text: "/start" };
const query = { from, id: "test_callback", message, data: "info:prices" };
async function responses(update: unknown) {
  const calls: any[] = [];
  await reply(update, pages, async (method, body) => {
    calls.push({ method, body });
  });
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE_MARKER|request_contact|web_app|telegram_id/);
  return calls;
}
test("info: /start clears legacy keyboard and uses a plain site link with no parameters", async () => {
  const result = await responses({ message });
  assert.equal(result.length, 2);
  assert.deepEqual(result[0].body.reply_markup, { remove_keyboard: true });
  assert.deepEqual(result[1].body.reply_markup.inline_keyboard.flat(), [
    { text: "Услуги и цены", callback_data: "info:prices" },
    { text: "Адрес и контакты", callback_data: "info:contacts" },
    { text: "Записаться", url: "https://lavie-massage.ru/#booking" },
  ]);
  assert.ok(result.every((c) => c.method === "sendMessage" && c.body.chat_id === chat.id));
});
test("info: public price list, contacts and previous text shortcuts", async () => {
  for (const [action, text] of [
    ["prices", pages.prices],
    ["contacts", pages.address],
  ]) {
    const calls = await responses({ callback_query: { ...query, data: "info:" + action } });
    assert.deepEqual(calls[0], { method: "answerCallbackQuery", body: { callback_query_id: query.id } });
    assert.equal(calls[1].body.text, text);
  }
  assert.match(pages.prices, /Пример · 45 мин · 1234 ₽/);
  for (const field of Object.values(contacts)) assert.ok(pages.address.includes(field));
  for (const text of ["услуги", "Цены", "💆 Услуги и цены", "Адрес", "📍 Контакты", "📅 Записаться"])
    assert.equal((await responses({ message: { ...message, text } })).length, 1);
  const items = CATALOG.filter((s) => !NOT_BOOKABLE.includes(s.name));
  const priceList = publicPages(items, contacts).prices;
  assert.ok(
    items.every((s) => priceList.includes(s.name + " · " + s.durationMinutes + " мин · " + s.price + " ₽")),
  );
  assert.ok(priceList.length <= 4096);
});
test("info: ignore personal input, groups, foreign identifiers and cancellation", async () => {
  for(const other of [{text:"PRIVATE_MARKER"},{text:"+00000000000"},{contact:{phone_number:"PRIVATE_MARKER"}}]){
    const calls=await responses({message:{...message,...other}});
    assert.equal(calls.length,1);
    assert.match(calls[0].body.text,/формой на нашем сайте/);
  }
  for (const other of [
    { text: "/cancel" },
    { text: "/book" },
    { text: "/start PRIVATE_MARKER" },

    { from: { ...from, is_bot: true } },
    { from: { ...from, id: 2 } },
    { chat: { ...chat, type: "group" } },
  ])
    assert.deepEqual(await responses({ message: { ...message, ...other } }), []);
  assert.deepEqual(await responses({ callback_query: { ...query, from: { ...from, id: 2 } } }), []);
  const legacy = await responses({ callback_query: { ...query, data: "cancel:PRIVATE_MARKER" } });
  assert.deepEqual(
    legacy.map((c) => c.method),
    ["answerCallbackQuery", "sendMessage"],
  );
  assert.match(legacy[1].body.text, /только на сайте/);
});
test("info: single poller advances offset, no backend calls, no duplicate reply", async (t) => {
  const stop = new AbortController();
  const calls: any[] = [];
  let polls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(options.body)), redirect: options.redirect });
    if (url.endsWith("/getUpdates") && ++polls === 3) stop.abort();
    return Response.json({ ok: true, result: [{ update_id: 41, message: { ...message, text: "цены" } }] });
  });
  await runInfo("1:synthetic", pages, stop.signal);
  assert.deepEqual(
    calls.map((c) => c.url),
    ["getUpdates", "sendMessage", "getUpdates", "getUpdates"].map(
      (m) => "https://api.telegram.org/bot1:synthetic/" + m,
    ),
  );
  assert.equal(calls[2].body.offset, 42);
  assert.ok(calls.every((c) => c.redirect === "error"));
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE_MARKER/);
});

const env = {
  DATA_POLICY: "RU_STRICT",
  TELEGRAM_ENABLED: "false",
  TELEGRAM_CLIENT_MODE: "info",
  TELEGRAM_INFO_TOKEN: "1:synthetic",
  NODE_ENV: "production",
};
const entry = 'require("./dist/clientBotRunner.js")';
test("info: fail closed on missing token, non-strict mode or backend secrets", () => {
  for (const invalid of [
    { TELEGRAM_INFO_TOKEN: "" },
    { DATA_POLICY: "COMPAT" },
    { TELEGRAM_ENABLED: "true" },
    { DATABASE_URL: "PRIVATE_MARKER" },
    { SHIELD_INBOX_KEY: "PRIVATE_MARKER" },
    { ADMIN_BOT_TOKEN: "PRIVATE_MARKER" },
    { CLIENT_BOT_TOKEN: "PRIVATE_MARKER" },
    { CHANNEL_API_KEYS: "PRIVATE_MARKER" },
    { SEED_ADMIN_PASSWORD: "PRIVATE_MARKER" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { UNKNOWN_SETTING: "PRIVATE_MARKER" },
  ]) {
    const result = spawnSync(process.execPath, ["-e", "global.fetch=()=>process.exit(99);" + entry], {
      env: { ...env, ...invalid },
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "Telegram info failed to start");
  }
});

for (const mode of ["off", "poll", "send", "backoff"]) {
  test("info: graceful shutdown during " + mode, { timeout: 6000 }, async (t) => {
    const code = `
      const mode=${JSON.stringify(mode)};
      const ready=()=>process.stdout.write("ready");
      global.fetch=async (url,{signal})=>{
        if(mode==="off") process.exit(98);
        if(mode==="backoff"){setImmediate(ready);throw Error("PRIVATE_MARKER "+url)}
        if(mode==="send" && url.endsWith("/getUpdates"))
          return Response.json({ok:true,result:[{update_id:2,message:${JSON.stringify(message)}}]});
        return new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>process.exit(97),10000);
          signal.addEventListener("abort",()=>{clearTimeout(timer);reject(Error("PRIVATE_MARKER"))});
          ready();
        });
      };
      ${entry};
      if(mode==="off") setImmediate(ready);
    `;
    const child = spawn(process.execPath, ["-e", code], {
      env: mode === "off" ? {} : env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    let logs = "";
    child.stderr.on("data", (chunk) => (logs += chunk));
    const closed = once(child, "close");
    const [chunk] = await once(child.stdout, "data");
    assert.equal(chunk.toString(), "ready");
    child.kill(mode === "send" || mode === "off" ? "SIGINT" : "SIGTERM");
    assert.deepEqual(await closed, [0, null]);
    assert.doesNotMatch(logs, /PRIVATE_MARKER|synthetic|123456|api.telegram.org/);
  });
}

test("info: compiled runtime works with just four files, no write access or backend", (t) => {
  const dir = mkdtempSync(resolve(".info-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ["bots", "content"]) mkdirSync(resolve(dir, sub));
  for (const file of [
    "clientBotRunner.js",
    "bots/clientBot.js",
    "content/catalog.js",
    "content/siteContent.js",
  ])
    copyFileSync(resolve("dist", file), resolve(dir, file));
  const result = spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=" + dir,
      "-e",
      `
    const assert=require("node:assert/strict");
    let calls=0;
    global.fetch=async (url,options)=>{
      const method=url.split("/").pop();
      calls++;
      if(calls===1 && method==="getUpdates") return Response.json({ok:true,result:[{update_id:3,message:${JSON.stringify(message)}}]});
      if(calls<=3 && method==="sendMessage")return Response.json({ok:true,result:{}});
      if(calls===4 && method==="getUpdates"){
        process.emit("SIGTERM");
        return Response.json({ok:true,result:[]});
      }
      process.exit(94);
    };
    require("./clientBotRunner.js");
    process.on("beforeExit",()=>assert.equal(calls,4));
  `,
    ],
    { env, cwd: dir, timeout: 3500, encoding: "utf8" },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout + result.stderr, "");
});
