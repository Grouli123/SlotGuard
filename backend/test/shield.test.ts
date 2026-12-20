import {mailbox} from "./mail-fixture";
import test from "node:test";
import assert from "node:assert/strict";
import { identity } from "../src/lib/inbox";
import { classify, inspect, recordPoll, snapshot } from "../src/lib/botGuard";
import { safeEqual } from "../src/lib/secureCompare";

test("provider identifiers and fallback keys", () => {
  const message = (peer_id: number) => ({
    type: "message_new",
    group_id: 2,
    object: { message: { peer_id, conversation_message_id: 1 } },
  });
  assert.notEqual(identity("vk", message(1)), identity("vk", message(2)));
  assert.equal(identity("vk", message(1)), identity("vk", message(1)));
  assert.ok(identity("max", { update_type: "bot_started", user: { user_id: 1 }, chat_id: 1, timestamp: 1000 }));
});
test("no missing or malformed webhook secrets", () => {
  for (const value of [undefined, null, {}, "", "wrong"]) assert.equal(safeEqual(value, "test"), false);
  assert.equal(safeEqual("test", "test"), true);
});
test("heartbeat ages out and rejects invalid data", () => {
  assert.equal(snapshot()[1].polling.state, "unknown");
  assert.equal(recordPoll("client", "invalid" as never), false);
  recordPoll("client", "ok");
  assert.equal(snapshot()[1].polling.state, "ok");
  assert.equal(snapshot(Date.now() + 101000)[1].polling.state, "stale");
});
test("polling errors remain distinct", () => {
  assert.deepEqual([0, 401, 403, 409, 429, 500].map(classify), [
    "network",
    "unauthorized",
    "forbidden",
    "conflict",
    "limited",
    "error",
  ]);
});
test("read-only Telegram probes with synthetic responses", async (t) => {
  const calls: string[] = [];
  let url = "";
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const method = path.split("/").pop()!;
    calls.push(method);
    return Response.json({ ok: true, result: method === "getMe" ? { id: 42, is_bot: true } : { url } });
  });
  assert.equal(await inspect("fake", "42"), "ok");
  assert.deepEqual(calls, ["getMe", "getWebhookInfo"]);
  assert.equal(await inspect("fake", "41"), "identity");
  assert.equal(await inspect("fake"), "unverified");
  url = "https://example.invalid";
  assert.equal(await inspect("fake", "42"), "webhook");
});

test("local API enforces channel separation and protects health details", async (t) => {
  const { config } = await import("../src/config");
  config.channelApiKeys.set("test-site", "site");
  config.channelApiKeys.set("test-tg", "telegram");
  const { createApp } = await import("../src/app");
  const server = createApp().listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  assert.equal((await fetch(base + "/api/admin/shield")).status, 401);
  for (const [key, status] of [
    ["test-site", 403],
    ["test-tg", 204],
  ] as const) {
    const res = await fetch(base + "/api/bot-heartbeat", {
      method: "POST",
      headers: { "X-Api-Key": key, "Content-Type": "application/json" },
      body: '{"state":"ok"}',
    });
    assert.equal(res.status, status);
  }
});

test("dedicated test recipient only", async (t) => {
  const { sendEmail } = await import("../src/lib/incidents");
  const box=await mailbox(t);
  delete process.env.SHIELD_SMTP_TEST_TO;
  assert.equal(await sendEmail("test", "test", true), false);
  process.env.SHIELD_SMTP_TEST_TO = "test@example.invalid";
  box.trust(false);
  assert.equal(await sendEmail("test","test",true),false);
  box.trust(true);
  box.fail=true;
  assert.equal(await sendEmail("test","test",true),false);
  box.fail=false;
  assert.equal(await sendEmail("test","test",true),true);
  assert.deepEqual(box.recipients,["RCPT TO:<test@example.invalid>"]);
  const {smtpSettings}=await import("../src/shield/smtp");
  const original=process.env.SHIELD_SMTP_APPROVED_HOST;
  process.env.SHIELD_SMTP_APPROVED_HOST="unknown.invalid";
  assert.equal(smtpSettings(),null);
  process.env.SHIELD_SMTP_APPROVED_HOST=original;
  process.env.SHIELD_SMTP_TEST_TO="other@unknown.invalid";
  assert.equal(smtpSettings(true),null);
  process.env.SHIELD_SMTP_TEST_TO="test@example.invalid";
  process.env.SHIELD_SMTP_PORT="1";
  assert.equal(await sendEmail("test","test",true),false);
  process.env.SHIELD_SMTP_SECURE="false";
  assert.equal(await sendEmail("test","test",true),false);
});

test("one existing polling loop, no token in error text", async (t) => {
  const { default: TelegramBot } = await import("../src/lib/telegramBot");
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    paths.push(url.split("/").pop()!);
    return Response.json({ ok: false, description: "synthetic-marker" }, { status: 409 });
  });
  const bot = new TelegramBot("synthetic-marker", { polling: true, role: "admin" });
  const error = await new Promise<Error>((resolve) =>
    bot.on("polling_error", (e) => {
      bot.stopPolling();
      resolve(e);
    }),
  );
  assert.deepEqual(paths, ["getUpdates"]);
  assert.ok(!error.message.includes("synthetic-marker"));
  assert.equal(snapshot()[0].polling.state, "conflict");
});

test("bot confirmation reuses a key only for the same submission", async (t) => {
  const { config } = await import("../src/config");
  const { BookingConversation } = await import("../src/services/bookingConversation");
  config.channelApiKeysByName.set("vk", "synthetic");
  const bot = new BookingConversation("vk", "123");
  const keys: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, options: any) => {
    keys.push(JSON.parse(options.body).idempotency_key);
    return Response.json({ id: 1 });
  });
  const session = () => ({
    step: "confirm",
    serviceId: 1,
    slot: { startAt: "2028-01-01T10:00:00Z" },
    phone: "+70000000000",
    name: "test",
  });
  Object.assign(bot, { session: session() });
  await Promise.all([bot.confirm(true), bot.confirm(true)]);
  Object.assign(bot, { session: session() });
  await bot.confirm(true);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test("production rejects demo keys and wrong SmartCaptcha key type", async () => {
  const { config, assertSecureConfig } = await import("../src/config");
  const original = { ...config };
  try {
    Object.assign(config, {
      nodeEnv: "production",
      jwtSecret: "x".repeat(48),
      allowedHosts: ["example.invalid"],
      sitePublicUrl: "https://example.invalid",
      trustProxy: 1,
      corsOrigins: [],
      smartCaptchaServerKey: "ysc1_test",
      channelApiKeysByName: new Map([["site", "site-dev-key"]]),
    });
    assert.throws(assertSecureConfig, /CHANNEL_API_KEYS/);
    config.channelApiKeysByName.clear();
    assert.throws(assertSecureConfig, /SmartCaptcha/);
  } finally {
    Object.assign(config, original);
  }
});

test("strict policy pins hosts, refuses Telegram and unknown services, preserves approved channels",async t=>{
 const {transport,allowed}=await import("../src/shield/policy");
 process.env.DATA_POLICY="RU_STRICT";
 process.env.RU_APPROVED="telegram,max,vk,site";
 t.after(()=>{delete process.env.DATA_POLICY;delete process.env.RU_APPROVED});
 const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({}));
 for(const [name,url] of [["telegram","https://api.telegram.org"],["max","https://unknown.invalid"],["other","https://unknown.invalid"],["captcha","https://smartcaptcha.cloud.yandex.ru"],["site","https://lavie-massage.ru:444"]]){
  await assert.rejects(transport(name as any)(url));
 }
 assert.equal(mock.mock.callCount(),0);
 assert.equal(allowed("smtp"),false);
 await transport("vk")("https://api.vk.com");
 await transport("max")("https://platform-api.max.ru");
 assert.equal(mock.mock.callCount(),2);
});
test("never serialize exception, headers or nested data in diagnostics or alerts",async t=>{
 const {safeError}=await import("../src/lib/processSafety");
 const {alertText}=await import("../src/shield/format");
 const err=Object.assign(new Error("marker"),{headers:{authorization:"marker"},response:{data:["marker"]}});
 const log=t.mock.method(console,"error",()=>{});
 safeError(err,err.headers,err.response);
 assert.deepEqual(log.mock.calls[0].arguments,["Application error"]);
 assert.doesNotMatch(alertText({id:"marker",kind:"marker",severity:"marker",source:"marker",firstAt:new Date(),recoveredAt:null},false),/marker/);
});

test("Telegram off before startup preserves site, VK and MAX keys",async()=>{
 const {spawnSync}=await import("node:child_process");
 const result=spawnSync(process.execPath,["--import","tsx","-e",`
 const assert=require("node:assert/strict");
 const {config}=require("./src/config.ts");
 assert.equal(config.adminBotToken,undefined);
 assert.equal(config.clientBotToken,undefined);
 assert.deepEqual([...config.channelApiKeysByName.keys()],["site","vk","max"]);
 const app=require("./src/app.ts").createApp();
 const server=app.listen(0,"127.0.0.1",async()=>{
 const res=await fetch("http://127.0.0.1:"+server.address().port+"/api/browser-policy");
 assert.deepEqual(await res.json(),{captcha:true,maps:false,analytics:false});
 server.close();
 });
 `],{env:{...process.env,DATA_POLICY:"RU_STRICT",RU_APPROVED:"max,vk,captcha",TELEGRAM_ENABLED:"true",ADMIN_BOT_TOKEN:"synthetic",CLIENT_BOT_TOKEN:"synthetic",CHANNEL_API_KEYS:"site:a,telegram:b,vk:c,max:d"},timeout:12000});
 assert.equal(result.status,0);
});

test("DNS filter rejects local, reserved and translated destinations",async()=>{
 const {publicAddress,resolvePublic}=await import("../src/shield/network");
 for(const ip of ["127.0.0.1","169.254.169.254","10.0.0.1","::1","fc00::1","fe80::1","::ffff:127.0.0.1","2001:db8::1","64:ff9b::1","invalid"])assert.equal(publicAddress(ip),false,ip);
 assert.equal(publicAddress("1.1.1.1"),true);
 await assert.rejects(resolvePublic("localhost"));
});
test("host evidence rejects stale, tampered, oversized and symlink reports",async()=>{
 const fs=await import("node:fs/promises");
 const {hostReport}=await import("../src/shield/host");
 const dir=await fs.mkdtemp("./host-"),p=dir+"/report",now=Date.now(),uid=process.getuid!();
 const data={version:1,at:now,checks:{integrity:"failed"},metrics:{ram:40,disk:50,inodes:1,connections:1}};
 try{
  await fs.writeFile(p,JSON.stringify(data),{mode:0o640});
  assert.equal((await hostReport(p,now,uid)).state,"ok");
  assert.equal((await hostReport(p,now+190000,uid)).state,"stale");
  assert.equal((await hostReport(p,now,uid+1)).state,"missing");
  await fs.symlink("report",p+".link");
  assert.equal((await hostReport(p+".link",now,uid)).state,"missing");
  await fs.chmod(p,0o666);assert.equal((await hostReport(p,now,uid)).state,"missing");
  await fs.chmod(p,0o640);
  for(const body of ["x".repeat(9000),JSON.stringify({...data,extra:"marker"}),JSON.stringify({...data,at:now+60000})]){
    await fs.writeFile(p,body);assert.equal((await hostReport(p,now,uid)).state,"missing");
  }
 }finally{await fs.rm(dir,{recursive:true})}
});

test("Metrika requires its own permission and switch without permitting server egress",async t=>{
 const {analyticsAllowed,allowed}=await import("../src/shield/policy");
 t.after(()=>{delete process.env.DATA_POLICY;delete process.env.RU_APPROVED;delete process.env.METRIKA_ENABLED});
 process.env.DATA_POLICY="RU_STRICT";
 process.env.RU_APPROVED="captcha,vk,max,metrika";
 assert.equal(analyticsAllowed(),false);
 process.env.METRIKA_ENABLED="true";
 assert.equal(analyticsAllowed(),true);
 assert.equal(allowed("metrika" as any),false);
 assert.equal(allowed("telegram"),false);
 process.env.RU_APPROVED="captcha,vk,max,notmetrika";
 assert.equal(analyticsAllowed(),false);
});
