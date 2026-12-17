import { fixtureAdmin } from "./admin-fixture";
import {mailbox} from "./mail-fixture";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "../src/db";
import { config } from "../src/config";
import { createApp } from "../src/app";
import { signAccessToken } from "../src/lib/jwt";
import {
  adminCard,
  backup,
  heartbeat,
  formatReport,
  readings,
  webCheck,
  databaseCheck,
} from "../src/shield/health";
import { maxSettings, configuration, inspectAdmin, subscribe, sendAdmin, readBotId } from "../src/shield/max";
import { processTask, scheduleDaily, collectSignals, manualCheck } from "../src/shield/tasks";
import { channels, deliver, observe } from "../src/lib/incidents";
import { maxSendMessage } from "../src/lib/maxApi";
import { checkAll } from "../src/lib/botGuard";
import { checkProvider } from "../src/lib/providerChecks";

const db = new URL(config.databaseUrl);
assert.ok(["localhost", "127.0.0.1"].includes(db.hostname) && /^\/shield_test(_\d+)?$/.test(db.pathname));
assert.equal(config.nodeEnv, "development");
const env = process.env;
for (const name of Object.keys(env)) if (name.startsWith("SHIELD_")) delete env[name];
const adminToken = "mock-owner-marker",
  customerToken = "mock-booking-marker",
  secret = "z".repeat(34);
const endpoint = "https://example.invalid/webhook/shield-max";
const notices: string[] = [];
const posts: { key: string; path: string; body: any }[] = [];
const logs: string[] = [];
let fault = 0,
  subscription = true,
  wrongId = false;
const original = globalThis.fetch;
let origin: string, token: string, port: number;
const http = createApp().listen(0, "127.0.0.1");
const log = console.error,
  warn = console.warn;
before(async () => {
  if (!http.listening) await new Promise((r) => http.once("listening", r));
  const address = http.address();
  assert.ok(address && typeof address !== "string");
  port = address.port;
  config.port = port;
  origin = "http://127.0.0.1:" + port;
  const admin = await fixtureAdmin({ login: "shield-owner", passwordHash: "unused" });
  token = signAccessToken({ login: admin.login, sub: admin.id, role: admin.role, ver: admin.tokenVersion });
  config.max.botToken = customerToken;
  config.max.webhookSecret = "customer-secret";
  Object.assign(env, {
    SHIELD_MAX_ID: "60",
    SHIELD_MAX_WEBHOOK: "https://example.invalid/webhook/max",
    SHIELD_INBOX_KEY: "c".repeat(64),
  });
  console.error = console.warn = (...args) => {
    logs.push(args.join(" "));
  };
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.origin === origin) return original(input, init);
    const key = new Headers(init?.headers).get("Authorization") || "";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    posts.push({ key, path: u.pathname, body });
    if (key === adminToken) {
      if (fault === -1) throw Error("transport " + adminToken);
      if (fault) return Response.json({ message: adminToken }, { status: fault });
      if (u.pathname === "/me") return Response.json({ is_bot: true, user_id: wrongId ? 9 : 70 });
      if (u.pathname === "/subscriptions")
        return Response.json(
          body
            ? { success: true }
            : {
                subscriptions: subscription
                  ? [{ url: endpoint, update_types: ["bot_started", "message_created"] }]
                  : [],
              },
        );
      if (u.pathname === "/messages") {
        assert.equal(u.search, "?user_id=" + env.SHIELD_MAX_ADMIN_USER_ID);
        notices.push(body.text);
        return Response.json({ message: { body: { mid: "sent" } } });
      }
    }
    if (key === customerToken) {
      if (u.pathname === "/me") return Response.json({ is_bot: true, user_id: 60 });
      if (u.pathname === "/subscriptions")
        return Response.json({ subscriptions: [{ url: env.SHIELD_MAX_WEBHOOK }] });
      if (u.pathname === "/messages") return Response.json({ message: { body: { mid: "customer" } } });
    }
    if (u.hostname === "example.invalid" && init?.method === "HEAD") return new Response(null, { status: 200 });
    throw Error("Unexpected request");
  };
});
after(async () => {
  console.error = log;
  console.warn = warn;
  globalThis.fetch = original;
  http.close();
  await prisma.$disconnect();
});
function enable() {
  Object.assign(env, {
    SHIELD_MAX_ADMIN_ENABLED: "true",
    SHIELD_MAX_ADMIN_TOKEN: adminToken,
    SHIELD_MAX_ADMIN_USER_ID: "101",
    SHIELD_MAX_ADMIN_ALLOWLIST: "102",
    SHIELD_MAX_ADMIN_BOT_ID: "70",
    SHIELD_MAX_ADMIN_WEBHOOK_URL: endpoint,
    SHIELD_MAX_ADMIN_WEBHOOK_SECRET: secret,
  });
}
const event = (text: string, mid: string, user_id = 101) => ({
  update_type: "message_created",
  timestamp: Date.now(),
  message: {
    sender: { user_id, is_bot: false },
    recipient: { chat_type: "dialog", user_id: 70 },
    body: { text, mid },
  },
});
const post = (e: any, s = secret, path = "shield-max") =>
  original(origin + "/webhook/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Max-Bot-Api-Secret": s },
    body: JSON.stringify(e),
  });
const api = (path = "", auth = true) =>
  original(origin + "/api/admin/shield" + path, {
    method: path ? "POST" : "GET",
    headers: auth ? { Authorization: "Bearer " + token } : {},
  });
let checks = 0;
const run = async () => {
  checks++;
  return 1;
};
test("disabled without token, no fallback to client MAX", async () => {
  env.SHIELD_MAX_ADMIN_ENABLED = "true";
  env.SHIELD_MAX_ADMIN_ID = "101";
  assert.equal(configuration(), "unconfigured");
  assert.equal((await post(event("/start", "a"))).status, 404);
  assert.equal(channels().max, false);
  assert.equal(await sendAdmin("test"), false);
  assert.equal(posts.length, 0);
  assert.equal((await adminCard()).configuration, "unconfigured");
  assert.equal(await checkProvider("max"), "ok");
});
test("isolated credentials and mandatory inbox key", async () => {
  enable();
  assert.ok(maxSettings());
  for (const [key, value] of Object.entries({
    SHIELD_MAX_ADMIN_TOKEN: customerToken,
    SHIELD_MAX_ADMIN_BOT_ID: "60",
    SHIELD_MAX_ADMIN_WEBHOOK_SECRET: config.max.webhookSecret,
    SHIELD_INBOX_KEY: "",
    SHIELD_MAX_ADMIN_USER_ID: "abc",
    SHIELD_MAX_ADMIN_WEBHOOK_URL: env.SHIELD_MAX_WEBHOOK,
  })) {
    const old = env[key];
    env[key] = value;
    assert.equal(maxSettings(), null);
    env[key] = old;
  }
  assert.equal(await readBotId(), "70");
  assert.deepEqual(await inspectAdmin(), { api: "ok", webhook: "ok" });
  assert.equal(await subscribe(), false);
  subscription = false;
  assert.equal((await inspectAdmin()).webhook, "webhook");
  assert.equal(await subscribe(), true);
  subscription = true;
  wrongId = true;
  assert.equal((await inspectAdmin()).api, "identity");
  assert.equal(await sendAdmin("test"), false);
  wrongId = false;
  fault = 401;
  assert.equal((await inspectAdmin()).api, "unauthorized");
  fault = 0;
});
test("critical alert, outage, independent email, retry after restart and recovery", async (t) => {
  const box=await mailbox(t);
  const now = Date.now() + 600000;
  await observe("client", "webhook");
  await observe("client", "webhook");
  const incident = await prisma.shieldIncident.findFirstOrThrow({ where: { openKey: "client" } });
  assert.equal(incident.severity, "critical");
  assert.equal(incident.repeats, 2);
  assert.equal(await prisma.shieldDelivery.count({ where: { incidentId: incident.id } }), 2);
  fault = 503;
  const attempts = await Promise.all([deliver("max", new Date(now)), deliver("max", new Date(now))]);
  assert.equal(attempts.filter((x) => x === false).length, 1);
  assert.equal(await deliver("email", new Date(now)), true);
  assert.ok(box.messages.length===1);
  assert.equal(await deliver("max", new Date(now + 1000)), undefined);
  fault = 0;
  const script = `
    global.fetch=async (url,options)=>{
      if(options.headers.Authorization!==process.env.SHIELD_MAX_ADMIN_TOKEN) throw Error("wrong channel");
      if(url.endsWith("/me")) return Response.json({is_bot:true,user_id:70});
      if(!JSON.parse(options.body).text.includes("Критично")) throw Error("wrong notification");
      return Response.json({message:{body:{mid:"retry"}}});
    };
    require("./src/lib/incidents.ts").deliver("max",new Date(${now + 61000})).then(x=>process.exit(x?0:1));`;
  const child = spawnSync(process.execPath, ["--import", "tsx", "-e", script], { timeout: 15000 });
  assert.equal(child.status, 0);
  const retry = await prisma.shieldDelivery.findFirstOrThrow({
    where: { incidentId: incident.id, channel: "max" },
  });
  assert.equal(retry.attempts, 2);
  assert.equal(retry.state, "accepted");
  await observe("client", "ok");
  assert.equal(await deliver("max", new Date(now + 125000)), true);
  assert.match(notices.at(-1)!, /Восстановлено/);
  assert.ok(notices.at(-1)!.includes(incident.id));
  assert.equal(await deliver("max", new Date(now + 210000)), undefined);
  assert.ok((await adminCard()).lastSent);
});
test("recovery waits for pending failure on each delivery channel", async () => {
  const now = Date.now() + 1500000;
  await observe("vk", "network");
  fault = 503;
  assert.equal(await deliver("max", new Date(now)), false);
  await observe("vk", "ok");
  fault = 0;
  assert.equal(await deliver("max", new Date(now + 61000)), true);
  assert.match(notices.at(-1)!, /Нет связи/);
  assert.equal(await deliver("max", new Date(now + 123000)), true);
  assert.match(notices.at(-1)!, /Восстановлено/);
});
test("owner only, obsolete allowlist ignored, invalid header, private chat boundary and rejected text IDs", async () => {
  assert.equal((await post(event("/status","obsolete",102))).status,403);
  assert.equal(await sendAdmin("test","102"),false);
  assert.equal((await post({update_type:"bot_started",user:{user_id:102},timestamp:Date.now(),chat_id:100})).status,403);
  const foreign = event("/status 101", "foreign", 404);
  assert.equal((await post(foreign)).status, 403);
  assert.equal((await post(event("/status", "forged"), "wrong")).status, 403);
  assert.equal((await post(event("/status", "cross"), "customer-secret")).status, 403);
  const group = event("/status", "group");
  group.message.recipient.chat_type = "chat";
  assert.equal((await post(group)).status, 403);
  const other = event("/status", "other");
  other.message.recipient.user_id = 60;
  assert.equal((await post(other)).status, 403);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ ...event("/status", "stale"), timestamp: 1 })).status, 400);
  assert.equal((await post(event("/incidents 999", "page"))).status, 200);
  assert.equal(await prisma.shieldMaxTask.count(), 0);
  assert.equal(
    (await post({ update_type: "bot_started", user: { user_id: 101 }, timestamp: Date.now(), chat_id: 100 }))
      .status,
    200,
  );
  assert.equal(await processTask(run), true);
  assert.match(notices.at(-1)!, /\/help/);
});
test("parallel duplicate webhook and command lease", async () => {
  const packet = event("/check", "repeat");
  const results = await Promise.all(Array.from({ length: 8 }, () => post(packet)));
  assert.ok(results.every((r) => r.ok));
  const claimed = await Promise.all(Array.from({ length: 5 }, () => processTask(run)));
  assert.equal(claimed.filter(Boolean).length, 1);
  assert.equal(checks, 1);
  assert.equal(await manualCheck(run), null);
  await collectSignals();
  assert.ok(await prisma.shieldIncident.findUnique({ where: { openKey: "shield-abuse" } }));
});
test("status, help, security, incidents, uptime, backup and start use real readings", async () => {
  await databaseCheck();
  assert.equal(await webCheck(false), "ok");
  env.SHIELD_SITE_URL = "https://example.invalid/";
  assert.equal(await webCheck(true), "ok");
  env.SHIELD_SITE_URL = "http://example.invalid";
  assert.equal(await webCheck(true), "unverified");
  delete env.SHIELD_SITE_URL;
  await observe("api", "ok");
  await observe("inbox", "ok", new Date(Date.now() - 110000));
  const rows = await readings();
  assert.equal(rows.find((r) => r.source === "inbox")?.state, "stale");
  assert.equal(rows.find((r) => r.source === "site")?.state, "unconfigured");
  const cases: Record<string, RegExp> = {
    "/start": /Безопасность/,
    "/status": /PostgreSQL — работает/,
    "/security": /Критические/,
    "/incidents": /Инциденты/,
    "/incidents 2": /стр. 2/,
    "/uptime": /PostgreSQL с/,
    "/backup": /не настроен/,
    "/help": /\/status/,
  };
  for (const [text, pattern] of Object.entries(cases)) {
    assert.equal((await post(event(text, "m-" + text))).status, 200);
    assert.ok(await processTask(run));
    assert.match(notices.at(-1)!, pattern);
  }
  assert.ok(!notices.join("").includes("всё защищено"));
});
test("daily unique across concurrent instances and restart, Moscow boundary and disabled", async () => {
  const before = new Date("2031-02-04T05:59:00Z"),
    now = new Date("2031-02-04T06:00:00Z");
  assert.equal(await scheduleDaily(now), false);
  env.SHIELD_MAX_DAILY_ENABLED = "true";
  assert.equal(await scheduleDaily(before), false);
  const made = await Promise.all(Array.from({ length: 6 }, () => scheduleDaily(now)));
  assert.equal(made.filter(Boolean).length, 1);
  await processTask(run, now);
  assert.match(notices.at(-1)!, /За 24 ч/);
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'require("./src/shield/tasks.ts").scheduleDaily(new Date("2031-02-04T07:00:00Z")).then(x=>process.exit(x?1:0))',
    ],
    { timeout: 15000 },
  );
  assert.equal(child.status, 0);
  const next = new Date(+now + 86400000);
  await scheduleDaily(next);
  fault = -1;
  await processTask(run, next);
  fault = 0;
  assert.equal(await processTask(run, new Date(+next + 180000)), false);
  assert.equal(await prisma.shieldMaxTask.count({ where: { state: "uncertain" } }), 1);
  env.SHIELD_MAX_DAILY_ENABLED = "false";
});
test("admin API access, safe check, no secret or ID in panel", async () => {
  assert.equal((await api("", false)).status, 401);
  assert.equal((await api("/max-check", false)).status, 401);
  assert.equal(await checkAll(true, true), 1);
  assert.equal((await api("/max-check")).status, 429);
  await prisma.shieldWindow.update({ where: { key: "manual" }, data: { until: new Date(0) } });
  assert.equal((await api("/max-check")).status, 200);
  const r = await api();
  assert.equal(r.status, 200);
  const data = (await r.json()) as any;
  assert.equal(data.maxAdmin.configuration, "configured");
  assert.equal(data.rows.find((x: any) => x.source === "max-admin").state, "ok");
  for (const s of [secret, customerToken, adminToken, endpoint]) assert.ok(!JSON.stringify(data).includes(s));
});
test("distinct client and admin webhook, customer messages never sent to admin", async () => {
  const n = await prisma.shieldMaxTask.count();
  const client = event("private-client-marker", "test-customer");
  client.message.recipient.user_id = 60;
  assert.equal((await post(client, secret, "max")).status, 403);
  assert.equal((await post(client, "customer-secret", "max")).status, 200);
  assert.equal(await prisma.shieldMaxTask.count(), n);
  assert.equal(await maxSendMessage("55", "client"), "customer");
  assert.equal(await sendAdmin("private-test"), true);
  assert.equal(posts.at(-2)?.key, customerToken);
  assert.equal(posts.at(-1)?.key, adminToken);
  assert.ok(!notices.join("").includes("private-client-marker"));
});
test("command limit and owner revalidation after rotation", async () => {
  env.SHIELD_MAX_ADMIN_USER_ID = "103";
  for (let i = 0; i < 16; i++) await post(event("/help", "limit-" + i, 103));
  assert.equal(await prisma.shieldMaxTask.count({ where: { state: "queued" } }), 12);
  env.SHIELD_MAX_ADMIN_USER_ID = "101";
  const n = notices.length;
  while (await processTask(run)) {}
  assert.equal(notices.length, n);
});
test("backup evidence, stale, failed and absent", async () => {
  const dir = await mkdtemp(join(process.cwd(), "tmp-shield-"));
  const file = join(dir, "evidence.json");
  env.SHIELD_BACKUP_STATUS_FILE = file;
  try {
    assert.equal((await backup()).state, "missing");
    await writeFile(file,JSON.stringify({backupAt:new Date(),restoreOK:true}));
    assert.equal((await backup()).result,"не проверено");
    assert.equal((await backup()).state,"unverified");
    await writeFile(file,JSON.stringify({backupAt:new Date(Date.now()-28*3600000)}));
    assert.equal((await backup()).state,"stale");
    for (const [age, ok, state] of [
      [0, true, "ok"],
      [30, true, "stale"],
      [0, false, "restore"],
    ] as const) {
      await writeFile(
        file,
        JSON.stringify({ backupAt: new Date(Date.now() - age * 3600000), restoreAt: new Date(), restoreOK: ok }),
      );
      assert.equal((await backup()).state, state);
    }
    assert.match(await formatReport("backup"), /ошибка/);
  } finally {
    delete env.SHIELD_BACKUP_STATUS_FILE;
    await rm(dir, { recursive: true });
  }
});
test("database outage bypass with recovery reconciliation", async (t) => {
  await mailbox(t);
  const fail = async () => {
    throw Error("synthetic outage");
  };
  const n = notices.length;
  await databaseCheck(fail);
  assert.equal(notices.length, n);
  await databaseCheck(fail);
  await databaseCheck(fail);
  assert.equal(notices.length, n + 1);
  await databaseCheck();
  const i = await prisma.shieldIncident.findFirstOrThrow({
    where: { source: "postgres" },
    include: { deliveries: true },
  });
  assert.equal(i.status, "recovered");
  assert.ok(notices.at(-1)!.includes(i.id));
  assert.equal(i.deliveries.filter((d) => d.state === "accepted").length, 2);
  assert.equal(i.deliveries.filter((d) => d.phase === "recovered").length, 2);
});
test("missed heartbeat and recovery without claiming VPS compromise", async () => {
  await heartbeat(new Date(Date.now() - 240000));
  await heartbeat();
  const i = await prisma.shieldIncident.findFirstOrThrow({ where: { source: "shield" } });
  assert.equal(i.kind, "stale");
  assert.equal(i.status, "recovered");
});
test("logs and replies never include mock keys", () => {
  for (const key of [adminToken, customerToken, secret]) assert.ok(![...logs, ...notices].join("").includes(key));
});

test("production entry point boots without admin token and with synthetic isolated configuration", async () => {
  for (const enabled of [false, true]) {
    const smoke = `
      const http=require("node:http");
      const real=global.fetch;
      let adminCalls=0, clientCalls=0;
      global.fetch=async (path,options)=>{
        const url=new URL(String(path));
        if(url.hostname==="127.0.0.1")return real(path,options);
        const admin=options.headers?.Authorization==="mock-owner-marker";
        if(admin)adminCalls++;else clientCalls++;
        if(url.pathname==="/me")return Response.json({is_bot:true,user_id:admin?70:60});
        if(url.pathname==="/subscriptions")return Response.json({subscriptions:[{url:admin?process.env.SHIELD_MAX_ADMIN_WEBHOOK_URL:process.env.SHIELD_MAX_WEBHOOK}]});
        return Response.json({message:{body:{mid:"mock"}}});
      };
      const server=http.createServer();
      server.listen(0,"127.0.0.1",()=>{
        process.env.PORT=String(server.address().port);
        server.close(()=>{
          require("./src/index.ts");
          setTimeout(async()=>{
            const health=await real("http://127.0.0.1:"+process.env.PORT+"/health");
            process.exit(health.ok&&clientCalls>=2&&(${enabled} ? adminCalls>=2 : adminCalls===0)?0:1);
          },1300);
        });
      });
    `;
    const child = spawnSync(process.execPath, ["--import", "tsx", "-e", smoke], {
      timeout: 12000,
      encoding: "utf8",
      env: {
        PATH: env.PATH,
        DATABASE_URL: env.DATABASE_URL,
        TZ: "Europe/Moscow",
        NODE_ENV: "production", DATA_POLICY:"RU_STRICT",RU_APPROVED:"max,max-admin,captcha",
        HOST: "127.0.0.1",
        JWT_SECRET: "e".repeat(48),
        SMARTCAPTCHA_SERVER_KEY: "mock-captcha",
        ALLOWED_HOSTS: "example.invalid",
        TRUST_PROXY: "1",
        SITE_PUBLIC_URL: "https://example.invalid",
        CORS_ORIGINS: "https://example.invalid",
        SHIELD_INBOX_KEY: "c".repeat(64),
        MAX_BOT_TOKEN: customerToken,
        MAX_WEBHOOK_SECRET: "customer-secret",
        SHIELD_MAX_ID: "60",
        SHIELD_MAX_WEBHOOK: env.SHIELD_MAX_WEBHOOK,
        SHIELD_MAX_ADMIN_ENABLED: "true",
        SHIELD_MAX_ADMIN_TOKEN: enabled ? adminToken : "",
        SHIELD_MAX_ADMIN_USER_ID: "101",
        SHIELD_MAX_ADMIN_BOT_ID: "70",
        SHIELD_MAX_ADMIN_WEBHOOK_URL: endpoint,
        SHIELD_MAX_ADMIN_WEBHOOK_SECRET: secret,
      },
    });
    assert.equal(child.status, 0);
    for (const key of [secret, customerToken, adminToken]) assert.ok(!(child.stdout + child.stderr).includes(key));
  }
});

test("read-only VPS reports and MAX command menu", async()=>{
 const {formatReport}=await import("../src/shield/health");
 for(const c of ["server","integrity","updates","firewall","waf"]){
  assert.match(await formatReport(c),/Проверка VPS/);
 }
 assert.match(await formatReport("database"),/PostgreSQL/);
 assert.match(await formatReport("bots"),/MAX/);
 assert.match(await formatReport("localization"),/допуск|подтверждение|отключено/);
 const menu = posts.find(p=>p.key===adminToken && p.body?.attachments)?.body.attachments[0];
 assert.equal(menu.type,"inline_keyboard");
 assert.deepEqual(menu.payload.buttons.map((r:any[])=>r.length), [2,2,2,2]);
 const expected="status security incidents database backup bots check help".split(" ");
 const {parseAdminCommand}=await import("../src/shield/menu");
 try {
   const help=await formatReport("help");
   assert.doesNotMatch(help,/\/(server|integrity|firewall|waf|updates|localization|uptime)/);
   assert.match(help,/Без отчёта VPS/);
   for(const cmd of ["daily","status","security","bots"]){
     const result=await formatReport(cmd);
     assert.doesNotMatch(result,/Проверка VPS|не настроен/);
     assert.match(result,/MAX/);
   }
   for(const [i,button] of menu.payload.buttons.flat().entries()){
     const owner = 801;
     env.SHIELD_MAX_ADMIN_USER_ID=String(owner);
     assert.equal(button.type,"message");
     assert.match(button.text,/^[А-Яа-яA-Z ]+$/u);
     assert.deepEqual(parseAdminCommand("/"+expected[i]),{command:expected[i],page:1});
     const packet=event(button.text,"menu-"+i,owner);
     assert.equal((await post(packet)).status,200);
     assert.equal((await post(packet)).status,200);
     const jobs=await prisma.shieldMaxTask.findMany({where:{state:"queued"}});
     assert.deepEqual(jobs.map(j=>j.command),[expected[i]]);
     const n=notices.length;
     assert.ok(await processTask(run));
     assert.equal(notices.length,n+1);
   }
   for(const text of ["daily","/daily","/check 2","/status extra","/incidents 21","//status","constructor"])
     assert.equal(parseAdminCommand(text),null);
   assert.deepEqual(parseAdminCommand("/incidents 20"),{command:"incidents",page:20});
   assert.equal(await sendAdmin("refuse", "101"),false);
 } finally { env.SHIELD_MAX_ADMIN_USER_ID="101"; }
});
