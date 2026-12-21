import { fixtureAdmin } from "./admin-fixture";
import {mailbox} from "./mail-fixture";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db";
import { config } from "../src/config";
import { enqueue, processOne, identity } from "../src/lib/inbox";
import { observe, deliver, cleanup } from "../src/lib/incidents";
import { checkProvider } from "../src/lib/providerChecks";
import { createApp } from "../src/app";
import { signAccessToken, signRefreshToken } from "../src/lib/jwt";
import { registerNotifyHandlers } from "../src/lib/notify";
import * as booking from "../src/services/slotBooking";
import * as schedule from "../src/services/schedule";
import { discountInfoForBookings, registerReferral } from "../src/lib/discounts";
import { verifyCaptcha } from "../src/lib/captcha";
import { spawnSync } from "node:child_process";

const url = new URL(config.databaseUrl);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && /^\/shield_test(_\d+)?$/.test(url.pathname));
assert.equal(config.nodeEnv, "development");
assert.equal(schedule.zone, "Europe/Moscow");
const actor = "synthetic";
let base: string;
const server = createApp();
for (const channel of ["site", "vk", "max", "telegram"]) config.channelApiKeys.set("test-" + channel, channel);
const http = server.listen(0, "127.0.0.1", () => {
  const addr = http.address();
  if (addr && typeof addr === "object") base = "http://127.0.0.1:" + addr.port;
});
after(async () => {
  http.close();
  await prisma.$disconnect();
});
const local = globalThis.fetch;
const call = (path: string, key = "site", data?: any, csrf = "") =>
  local(base + "/api" + path, {
    method: data ? "POST" : "GET",
    headers: { "X-Api-Key": "test-" + key, "Content-Type": "application/json", "X-Csrf-Token": csrf },
    body: data ? JSON.stringify(data) : undefined,
  });
let masterId: number, serviceId: number, longId: number;
let date = schedule.plus(schedule.today(), 3);
while (new Date(date + "T12:00Z").getUTCDay() !== 1) date = schedule.plus(date, 1);
const time = (clock: string, d = date) => new Date(d + "T" + clock + ":00");
const available = (d = date, id = serviceId) =>
  booking.findAvailableStartTimes({ masterId, serviceId: id, date: d });
const phone = (n: number) => "+7000000" + String(n).padStart(4, "0");
const params = (n: number, clock: string, d = date) => ({
  channel: "telegram" as const,
  telegramId: String(n),
  clientPhone: phone(n),
  clientName: actor,
  masterId,
  serviceId,
  startAt: time(clock, d),
  policyAccepted: true,
});

test("PG16 empty fixture, services and master", async () => {
  assert.equal(await prisma.master.count(), 0);
  assert.match((await prisma.$queryRawUnsafe<any[]>("SHOW server_version"))[0].server_version, /^16\./);
  masterId = (await prisma.master.create({ data: { name: actor } })).id;
  for (const durationMinutes of [60, 120]) {
    const row = await prisma.service.create({
      data: { durationMinutes, name: actor + durationMinutes, price: 1000 },
    });
    if (durationMinutes === 60) serviceId = row.id;
    else longId = row.id;
  }
  assert.equal((await call("/services")).status, 200);
});

test("Moscow, midnight, weekends, leave, lunch and rolling extension", async () => {
  assert.equal(schedule.plus("2027-12-31", 1), "2028-01-01");
  assert.equal(time("00:00").getUTCHours(), 21);
  const p = schedule.pattern.parse({
    masterId,
    date,
    days: 7,
    week: [0, 1, 2, 3, 4],
    start: "09:00",
    end: "21:00",
    lunch: ["13:00", "14:00"],
    exclude: [schedule.plus(date, 4), schedule.plus(date, 4)],
    auto: true,
  });
  await schedule.openSchedule(p, actor);
  const times = await available();
  assert.ok(times.length > (await available(date, longId)).length);
  assert.equal(
    times.some((t) => t.getHours() === 13),
    false,
  );
  for (const offset of [4, 5, 6, 7]) assert.equal((await available(schedule.plus(date, offset))).length, 0);
  await schedule.extendSchedules(schedule.plus(date, 1));
  assert.ok((await available(schedule.plus(date, 7))).length);
  assert.ok(((await (await call("/slots?date=" + date + "&service_id=" + serviceId)).json()) as any[]).length);
});

test("closed hours, lead time and duration crossing midnight rejected", async () => {
  await schedule.closeSchedule({ masterId, from: date, to: date, hours: ["18:00", "19:00"] }, actor);
  for (const startAt of [
    new Date(0),
    time("18:00"),
    time("13:00"),
    time("23:45"),
    time("10:00", schedule.plus(date, 6)),
  ])
    await assert.rejects(booking.createClientBooking({ ...params(1, "10:00"), startAt }), { status: 409 });
});

test("concurrent double booking, buffers, confirmation, notifications and reopening", async () => {
  const notices: string[] = [];
  registerNotifyHandlers({
    onNewPendingBooking: () => {
      notices.push("new");
    },
    onBookingConfirmed: () => {
      notices.push("yes");
    },
    onBookingCancelled: () => {
      notices.push("cancel");
    },
  });
  const result = await Promise.allSettled([1, 2].map((n) => booking.createClientBooking(params(n, "10:00"))));
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  const row = await prisma.booking.findFirstOrThrow();
  assert.equal(
    (await available()).some((t) => +t === +time("11:00")),
    false,
  );
  await booking.confirmBooking({ bookingId: row.id, adminId: null, actor });
  await booking.adminCancelBooking({ bookingId: row.id, actor });
  assert.deepEqual(notices, ["new", "yes", "cancel"]);
  assert.ok((await available()).some((t) => +t === +time("10:00")));
});

test("idempotent parallel retry, status scope and cancellation ownership", async () => {
  const input = { ...params(3, "10:00"), idempotencyKey: "test-retry" };
  const [a, b] = await Promise.all([booking.createClientBooking(input), booking.createClientBooking(input)]);
  assert.equal(a.id, b.id);
  await assert.rejects(booking.createClientBooking({ ...input, telegramId: "4" }), { status: 409 });
  assert.equal((await call("/bookings/" + a.id + "/status", "telegram",{external_id:"4"})).status, 404);
  assert.equal((await call("/bookings/" + a.id + "/status", "telegram",{external_id:"3"})).status, 200);
  assert.equal((await booking.listClientBookings({ channel: "telegram", externalId: "4" })).length, 0);
  await assert.rejects(
    booking.cancelBookingByExternalId({ bookingId: a.id, channel: "telegram", externalId: "4" }),
    { status: 403 },
  );
  await booking.cancelBookingByExternalId({ bookingId: a.id, channel: "telegram", externalId: "3" });
});

test("SmartCaptcha response, CSRF, site proof and invalid fields", async (t) => {
  process.env.DATA_POLICY="RU_STRICT";
  process.env.RU_APPROVED="captcha";
  t.after(()=>{delete process.env.DATA_POLICY;delete process.env.RU_APPROVED});
  config.smartCaptchaServerKey = "synthetic";
  let status = 503;
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "ok" }, { status }));
  assert.equal(await verifyCaptcha("synthetic"), false);
  assert.equal(await verifyCaptcha(undefined), false);
  status = 200;
  const token = ((await (await call("/csrf-token")).json()) as any).csrf_token;
  const body = {
    service_id: serviceId,
    start_at: time("10:00").toISOString(),
    client_name: actor,
    client_phone: phone(5),
    captcha_token: "synthetic",
    consent_version:"consent-2",policy_accepted: true,
  };
  assert.equal((await call("/bookings", "site", body)).status, 403);
  assert.equal((await call("/bookings", "site", { ...body, start_at: "invalid" }, token)).status, 400);
  assert.equal((await call("/bookings","site",{...body,client_phone:"++70000000005"},token)).status,400);
  assert.equal((await call("/bookings","site",{...body,referrer_phone:"-- --"},token)).status,400);
  const res = await call("/bookings", "site", body, token);
  assert.equal(res.status, 201);
  assert.equal(await verifyCaptcha("synthetic"),false);
  const { id, cancel_token, invitation_proof } = (await res.json()) as any;
  assert.equal(invitation_proof,undefined);
  const invitationPath = "/bookings/"+id+"/invitation";
  assert.equal((await call(invitationPath,"site",{proof:cancel_token},token)).status,403);
  assert.equal((await prisma.booking.findUniqueOrThrow({where:{id},include:{client:true}})).client.inviteCode,null);
  const path = "/bookings/" + id + "/cancel";
  assert.equal((await call(path, "site", { phone: phone(5) }, token)).status, 403);
  assert.equal((await call(path,"site",{phone:phone(5)+"abc",cancel_token},token)).status,400);
  assert.equal((await call(path, "site", { phone: phone(5), cancel_token }, token)).status, 200);
});

test("bot API requires its own sender and checks the idempotency header", async () => {
  const data = {
    client_name:actor,client_phone:phone(5),start_at:time("10:00").toISOString(),
    service_id:serviceId,consent_version:"consent-2",policy_accepted:true
  };
  const n=await prisma.booking.count();
  for(const [channel,fields] of [["max",{vk_id:"42"}],["vk",{max_id:"42"}],["max",{max_id:"0"}]] as const) {
    const response=await call("/bookings",channel,{...data,...fields});
    assert.equal(response.status,400);
    assert.equal((await response.json() as any).code,"INVALID_SENDER");
  }
  const response=await local(base+"/api/bookings",{
    method:"POST",headers:{"X-Api-Key":"test-max","Content-Type":"application/json","Idempotency-Key":"x".repeat(101)},
    body:JSON.stringify({...data,max_id:"42"})
  });
  assert.equal(response.status,400);
  assert.equal(await prisma.booking.count(),n);
});

test("MAX and VK channels, course prices, referral", async () => {
  for (const [channel, n, sessions] of [
    ["max", 6, 5],
    ["vk", 7, 10],
  ] as const) {
    const data = {
      ...params(n, "10:00", schedule.plus(date, n - 5)),
      channel,
      telegramId: undefined,
      [channel + "Id"]: String(n),
      courseSessions: sessions,
    };
    const row = await booking.createClientBooking(data);
    assert.equal(row.client.telegramId, null);
    assert.equal(row.client.vkId, null);
    assert.equal(row.client.maxId, null);
    assert.equal(Number(row.coursePrice), sessions === 5 ? 4500 : 8500);
    await booking.confirmBooking({ bookingId: row.id, adminId: null, actor });
    assert.equal((await booking.listClientBookings({ channel, externalId: String(n) })).length, 1);
    await booking.markVisit({ bookingId: row.id, discount: null, actor });
    const [course] = await booking.listClientCourses({ channel, externalId: String(n) });
    assert.equal(course.sessionsLeft, sessions - 1);
    assert.equal(course.sessionsTotal, sessions);
  }
  for(const channelUserId of ["6","7"]) {
    const row=await prisma.booking.findFirstOrThrow({where:{channelUserId},include:{client:true}});
    assert.equal(row.client.inviteCode,null);
    if(channelUserId==="6")await joinFixture(row.clientId);
  }
  assert.equal((await registerReferral(phone(6), phone(8))).ok, true);
  assert.equal((await registerReferral(phone(6), phone(8))).ok, false);
});

test("account submission ceiling", async () => {
  const d = schedule.plus(date, 3);
  for (const clock of ["10:00", "15:00"]) await booking.createClientBooking(params(9, clock, d));
  await assert.rejects(booking.createClientBooking(params(9, "18:00", d)), { status: 429 });
});

test("encrypted inbox across process restart and concurrent workers", async () => {
  const e = {
    type: "message_new",
    group_id: 2,
    event_id: "evt",
    secret: "synthetic",
    object: { message: { text: "test-marker" } },
  };
  await Promise.all(Array.from({ length: 12 }, () => enqueue("vk", e)));
  process.env.DATA_POLICY="RU_STRICT";
  assert.equal(await processOne(async()=>{throw Error("blocked provider")}),false);
  delete process.env.DATA_POLICY;
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'const {enqueue}=require("./src/lib/inbox.ts");enqueue("vk",' +
        JSON.stringify(e) +
        ").then(()=>process.exit(0))",
    ],
    { timeout: 15000 },
  );
  assert.equal(child.status, 0);
  assert.equal(await prisma.shieldEvent.count(), 1);
  const row = await prisma.shieldEvent.findFirstOrThrow();
  assert.ok(!Buffer.from(row.payload!).includes("test-marker"));
  let calls = 0;
  await Promise.all(
    Array.from({ length: 8 }, () =>
      processOne(async (_, event) => {
        calls++;
        assert.equal(event.secret, undefined);
        assert.equal(event.object.message.text, "test-marker");
      }),
    ),
  );
  assert.equal(calls, 1);
  assert.equal((await prisma.shieldEvent.findFirstOrThrow()).state, "done");
  assert.equal(await enqueue("max", { update_type: "message_created" }), false);
  assert.notEqual(
    identity("max", { update_type: "message_callback", callback: { callback_id: "1" } }),
    identity("max", { update_type: "message_callback", callback: { callback_id: "2" } }),
  );
});

test("failed handler, retry, abandoned lease and cleanup", async () => {
  await enqueue("max", { update_type: "message_created", message: { body: { mid: "m" } } });
  await processOne(async () => {
    throw Error("synthetic");
  });
  const failed = await prisma.shieldEvent.findFirstOrThrow({ where: { state: "queued" } });
  assert.ok(failed.payload);
  assert.equal(
    await processOne(async () => {
      throw Error("unexpected early retry");
    }),
    false,
  );
  await prisma.shieldEvent.update({ where: { id: failed.id }, data: { state: "running", nextAt: new Date(0) } });
  await processOne(async () => {});
  await prisma.shieldEvent.update({ where: { id: failed.id }, data: { createdAt: new Date(0) } });
  await cleanup();
  assert.equal(await prisma.shieldEvent.count({ where: { id: failed.id } }), 0);
});

test("incidents, acknowledgment, access/refresh boundaries, retry and recovery", async (t) => {
  Object.assign(process.env, {
    SHIELD_MAX_ADMIN_ENABLED: "true",
    SHIELD_MAX_ADMIN_TOKEN: "mock-admin",
    SHIELD_MAX_ADMIN_USER_ID: "123",
    SHIELD_MAX_ADMIN_BOT_ID: "321",
    SHIELD_MAX_ADMIN_WEBHOOK_URL: "https://example.invalid/webhook/shield-max",
    SHIELD_MAX_ADMIN_WEBHOOK_SECRET: "a".repeat(32),
    SHIELD_INBOX_KEY: "b".repeat(64),
  });
  const box=await mailbox(t);
  config.max.botToken = "synthetic";
  const admin = await fixtureAdmin({ login: actor, passwordHash: "unused" });
  const payload = { sub: admin.id, login: actor, role: "admin", ver: 0 };
  const get = (token: string, path = "", method = "GET") =>
    local(base + "/api/admin/shield" + path, { method, headers: { Authorization: "Bearer " + token } });
  const access = signAccessToken(payload);
  const manual = (client_name:string, client_phone:string) => local(base+"/api/admin/bookings/manual", {
    method:"POST", headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},
    body:JSON.stringify({service_id:serviceId,start_at:time("10:00").toISOString(),client_name,client_phone})
  });
  assert.equal((await manual(actor,"letters-only")).status,400);
  assert.equal((await manual("  ",phone(11))).status,400);
  assert.equal((await get(signRefreshToken(payload))).status, 401);
  // A later timestamp may acquire the lock first. Test concurrency and late delivery separately.
  const observedAt=new Date();
  await Promise.all([observe("admin", "conflict",observedAt), observe("admin", "conflict",observedAt)]);
  await observe("admin","ok",new Date(+observedAt-1));
  const event = await prisma.shieldIncident.findFirstOrThrow();
  assert.equal(event.repeats, 2);
  assert.equal(event.recoveredAt,null);
  assert.equal(await prisma.shieldDelivery.count(), 2);
  assert.equal((await get(access, "/" + event.id + "/ack", "POST")).status, 200);
  const view = (await (await get(access)).json()) as any;
  process.env.SHIELD_SMTP_TEST_TO="test@example.invalid";
  assert.equal((await get(signRefreshToken(payload),"/smtp-test","POST")).status,401);
  assert.equal((await get(access,"/smtp-test","POST")).status,200);
  assert.equal((await get(access,"/smtp-test","POST")).status,429);
  assert.equal(await prisma.auditLog.count({where:{action:"smtp-test",actor:"admin:"+admin.id}}),1);
  assert.equal(view.incidents[0].status, "acknowledged");
  assert.ok(!JSON.stringify(view).includes("example.invalid"));
  box.fail=true;
  const mock = t.mock.method(globalThis, "fetch", async (path: string) =>
    path.endsWith("/me")
      ? Response.json({ is_bot: true, user_id: 321 })
        : Response.json({ message: { body: { mid: "x" } } }),
  );
  const now = Date.now() + 1000;
  assert.equal(await deliver("email", new Date(now)), false);
  assert.equal(await deliver("max", new Date(now)), true);
  box.fail=false;
  assert.equal(await deliver("email", new Date(now + 1000)), undefined);
  // A new Node process must resume the persisted retry. Keep the local TLS server responsive.
  const child=(await import("node:child_process")).spawn(process.execPath,["--import","tsx","-e",
    'require("./src/lib/incidents.ts").deliver("email",new Date('+ (now+61000) +')).then(ok=>process.exit(ok?0:1))'],
    {timeout:20000,stdio:"ignore"});
  assert.equal((await (await import("node:events")).once(child,"exit"))[0],0);
  assert.equal(await deliver("email", new Date(now + 62000)),undefined);
  await observe("admin", "ok");
  assert.equal(await deliver("email", new Date(now + 125000)), true);
  assert.equal(await deliver("max", new Date(now + 125000)), true);
  assert.equal(mock.mock.callCount(), 3);
  assert.equal((await prisma.shieldIncident.findFirstOrThrow()).status, "recovered");
  await prisma.admin.update({ where: { id: admin.id }, data: { tokenVersion: 1 } });
  assert.equal((await get(access)).status, 401);
});

test("MAX and VK metadata, webhook mismatch and provider failures", async (t) => {
  Object.assign(process.env, {
    SHIELD_MAX_ID: "42",
    SHIELD_MAX_WEBHOOK: "https://example.invalid/max",
    SHIELD_VK_WEBHOOK: "https://example.invalid/vk",
  });
  Object.assign(config.vk, { groupId: 42, groupToken: "synthetic", secretKey: "synthetic" });
  config.max.botToken = "synthetic";
  let status = 200;
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const data = path.endsWith("/me")
      ? { user_id: 42, is_bot: true }
      : path.endsWith("/subscriptions")
        ? { subscriptions: [{ url: "https://example.invalid/max" }] }
        : path.endsWith("getById")
          ? { response: { groups: [{ id: 42 }] } }
          : {
              response: { items: [{ url: "https://example.invalid/vk", secret_key: "synthetic", status: "ok" }] },
            };
    return Response.json(data, { status });
  });
  assert.equal(await checkProvider("max"), "ok");
  assert.equal(await checkProvider("vk"), "ok");
  process.env.SHIELD_MAX_ID = "41";
  assert.equal(await checkProvider("max"), "identity");
  process.env.SHIELD_VK_WEBHOOK = "https://example.invalid/changed";
  assert.equal(await checkProvider("vk"), "webhook");
  status = 401;
  assert.equal(await checkProvider("max"), "unauthorized");
  status = 429;
  assert.equal(await checkProvider("vk"), "limited");
});

test("authenticated HTTP delivery persisted once and invalid secret ignored", async () => {
  config.max.webhookSecret = "synthetic";
  const post = (secret: string) =>
    local(base + "/webhook/max", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Max-Bot-Api-Secret": secret },
      body: JSON.stringify({
        update_type: "message_callback",
        callback: { callback_id: "cb", user: { user_id: 123 } },
      }),
    });
  assert.equal((await post("wrong")).status, 403);
  const responses = await Promise.all([post("synthetic"), post("synthetic")]);
  assert.ok(responses.every((r) => r.status === 200));
  assert.equal(await prisma.shieldEvent.count({ where: { state: "queued" } }), 1);
});

test("racing confirmation and owner cancellation cannot both win", async () => {
  const row = await booking.createClientBooking(params(10, "15:00"));
  const actions = await Promise.allSettled([
    booking.confirmBooking({ bookingId: row.id, adminId: null, actor }),
    booking.cancelBookingByExternalId({ bookingId: row.id, channel: "telegram", externalId: "10" }),
  ]);
  assert.equal(actions.filter((r) => r.status === "fulfilled").length, 1);
});

test("notification adapters route to the originating channel only", async (t) => {
  const { registerClientNotifications } = await import("../src/lib/clientNotifications");
  const { notify } = await import("../src/lib/notify");
  registerClientNotifications();
  config.clientBotToken = "synthetic";
  config.vk.groupToken = "synthetic";
  config.max.botToken = "synthetic";
  const hosts: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const host = new URL(path).hostname;
    hosts.push(host);
    return Response.json({ ok: true, response: 1, message: { body: { mid: "test" } } });
  });
  for (const channel of ["telegram", "vk", "max"] as const) {
    const row = await prisma.booking.findFirstOrThrow({
      where: { channel },
      include: { client: true, service: true },
    });
    await notify.bookingConfirmed(row);
  }
  assert.deepEqual(hosts, ["api.vk.com", new URL(config.max.apiBaseUrl).hostname]);
});

test("site submission limit applies to invalid synthetic submissions", async () => {
  const results = [];
  for (let i = 0; i < 6; i++) results.push((await call("/bookings", "site", {})).status);
  assert.equal(results.at(-1), 429);
});

test("TOTP is required, consumed once and refresh revoked at logout", async () => {
  const { authenticator } = await import("otplib");
  const { hash } = await import("argon2");
  const { randomBytes } = await import("node:crypto");
  const password = randomBytes(24).toString("base64url") + "!a2A";
  const totpSecret = authenticator.generateSecret();
  const login = "test-admin";
  await fixtureAdmin({ login, passwordHash: await hash(password), totpSecret });
  const auth = (totp_code?: string) => call("/admin/login", "site", { login, password, totp_code });
  assert.equal((await auth()).status, 401);
  const code = authenticator.generate(totpSecret);
  const success = await auth(code);
  assert.equal(success.status, 200);
  assert.equal((await auth(code)).status, 401);
  const { access_token, refresh_token } = (await success.json()) as any;
  const refresh = () => call("/admin/refresh", "site", { refresh_token });
  assert.equal((await refresh()).status, 200);
  const out = await local(base + "/api/admin/logout", {
    method: "POST",
    headers: { Authorization: "Bearer " + access_token },
  });
  assert.ok(out.ok);
  assert.equal((await refresh()).status, 401);
});

test("CORS and JSON security headers", async () => {
  const r = await local(base + "/health", { headers: { Origin: "https://example.invalid" } });
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
});

test("VK group and secret boundary before queue registration", async () => {
  Object.assign(config.vk, { groupToken: "synthetic", secretKey: "synthetic", groupId: 42 });
  config.vk.confirmationCode = "synthetic-confirmation";
  const send = (group_id: number, secret: string, type = "message_new") =>
    local(base + "/webhook/vk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        group_id,
        secret,
        event_id: "evt-2",
        object: { message: { from_id: 100, text: "hello" } },
      }),
    });
  const n = await prisma.shieldEvent.count();
  assert.equal((await send(42, "", "confirmation")).status,403);
  assert.equal((await send(42, "wrong", "confirmation")).status,403);
  assert.equal(await (await send(42, "synthetic", "confirmation")).text(),"synthetic-confirmation");
  assert.equal((await send(43, "synthetic")).status, 403);
  assert.equal((await send(42, "wrong")).status, 403);
  assert.equal(await prisma.shieldEvent.count(), n);
  assert.equal(await (await send(42, "synthetic")).text(), "ok");
  assert.equal(await (await send(42, "synthetic")).text(), "ok");
  assert.equal(await prisma.shieldEvent.count(), n + 1);
});

test("production browser cookie, cross-origin rejection, rotation, logout and no bearer fallback",async()=>{
 const {request}=await import("node:http");
 const {hash}=await import("argon2");
 const pass=(await import("node:crypto")).randomBytes(26).toString("base64url")+"!2Aa";
 const login="browser-only";
 await fixtureAdmin({login,passwordHash:await hash(pass)});
 const old=config.nodeEnv;
 const domain="admin.lavie-massage.ru",origin="https://"+domain;
 config.allowedHosts.push(domain);
 server.set("trust proxy",1);
 config.nodeEnv="production";
 const call=(path:string,cookie="",from=origin,csrf=true)=>new Promise<any>((resolve,reject)=>{
  const req=request(base+"/api/admin/"+path,{method:path==="session"?"GET":"POST",headers:{Host:domain,"X-Forwarded-Proto":"https","Content-Type":"application/json",Origin:from,Cookie:cookie,...(csrf?{"X-SlotGuard":"admin"}:{})}},r=>{
   let body="";r.on("data",b=>body+=b);r.on("end",()=>resolve({code:r.statusCode,body,cookie:r.headers["set-cookie"]?.[0]}));
  });req.on("error",reject);req.end(path==="login"?JSON.stringify({login,password:pass}):undefined);
 });
 try{
   assert.equal((await call("login","","https://lavie-massage.ru")).code,403);
   assert.equal((await call("login","",origin,false)).code,403);
   const one=await call("login");assert.equal(one.code,200);
   for(const flag of ["HttpOnly","Secure","SameSite=Strict","Path=/","__Host-sg="])assert.ok(one.cookie.includes(flag));
   assert.ok(!one.cookie.includes("Domain="));assert.doesNotMatch(one.body,/token/i);
   const cookie=one.cookie.split(";")[0];
   assert.equal((await call("session",cookie)).code,200);
   await prisma.admin.update({where:{login},data:{mustChangePassword:true,totpPendingSecret:"synthetic-pending"}});
   const two=await call("login");assert.equal(two.code,200);
   assert.equal(JSON.parse(two.body).must_change_password,true);
   const current=await prisma.admin.findUniqueOrThrow({where:{login}});
   assert.equal(current.totpPendingSecret,null);
   assert.equal(current.mustChangePassword,true);
   assert.equal((await call("session",cookie)).code,401);
   assert.equal((await call("refresh",cookie)).code,401);
   const next=two.cookie.split(";")[0];
   await prisma.admin.update({where:{login},data:{totpPendingSecret:"synthetic-pending"}});
   assert.equal((await call("logout",next,"https://lavie-massage.ru")).code,403);
   assert.equal((await call("logout",next)).code,200);
   assert.equal((await prisma.admin.findUniqueOrThrow({where:{login}})).totpPendingSecret,null);
   assert.equal((await call("session",next)).code,401);
 }finally{config.nodeEnv=old;config.allowedHosts.pop()}
});

test("inbox backpressure keeps duplicate safe, new events receive retryable refusal",async()=>{
 const data={type:"message_new",group_id:2,event_id:"queue-accepted",object:{message:{text:"test-only"}}};
 assert.equal(await enqueue("vk",data),true);
 await prisma.shieldEvent.createMany({data:Array.from({length:2000},(_,i)=>({id:"synthetic-capacity-"+i,provider:"vk",state:"queued",payload:Buffer.alloc(1)}))});
 try {
   assert.equal(await enqueue("vk",data),true);
   await assert.rejects(enqueue("vk",{...data,event_id:"over-limit"}),{status:503});
 }finally{
   await prisma.shieldEvent.deleteMany({where:{id:{startsWith:"synthetic-capacity-"}}});
 }
});

test("restricted harness runs the application as sg_runtime", {skip:url.username!=="sg_runtime"}, async()=>{
  const [rights]=await prisma.$queryRaw<{user_name:string; limited:boolean}[]>`
    SELECT current_user::text AS user_name,
      NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls
      AND NOT has_schema_privilege('public','CREATE')
      AND NOT has_table_privilege('clients','DELETE')
      AND NOT has_table_privilege('admins','INSERT')
      AND NOT has_table_privilege('audit_log','DELETE') AS limited
    FROM pg_roles WHERE rolname=current_user`;
  assert.deepEqual(rights,{user_name:"sg_runtime",limited:true});
});

test("TOTP enrollment, emergency backup login, single use, disable and revocation", async (t) => {
  const { authenticator } = await import("otplib");
  const { hash } = await import("argon2");
  const password = (await import("node:crypto")).randomBytes(24).toString("base64url")+"!a2A";
  const login = "factor-test";
  const a = await fixtureAdmin({ login, passwordHash: await hash(password) });
  let token = signAccessToken({ login, sub: a.id, role: a.role, ver: a.tokenVersion });
  const factor = (path:string, body:object) => local(base + "/api/admin/2fa/"+path, {
    method:"POST", headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"}, body:JSON.stringify(body)
  });
  assert.equal((await factor("setup",{password:"invalid"})).status,403);
  const setup = await factor("setup",{password});
  assert.equal(setup.status,200);
  const {secret} = await setup.json() as any;
  const enabled = await factor("enable",{code:authenticator.generate(secret)});
  assert.equal(enabled.status,200);
  const codes = (await enabled.json() as any).backup_codes;
  assert.equal(codes.length,10);
  assert.equal((await factor("setup",{password})).status,401);
  // Separate loopback client. The previous login tests consume the first client's budget.
  const { Agent } = await import("undici");
  const agent = new Agent({localAddress:"127.0.0.2"});
  t.after(() => agent.close());
  const recover = () => local(base+"/api/admin/login",{
    method:"POST", headers:{"Content-Type":"application/json","X-Api-Key":"test-site"},
    body:JSON.stringify({login,password,totp_code:codes[0]}), dispatcher:agent
  } as RequestInit);
  const result = await recover();
  assert.equal(result.status,200);
  token = (await result.json() as any).access_token;
  assert.equal((await recover()).status,401);
  assert.equal(await prisma.adminBackupCode.count({where:{adminId:a.id,usedAt:null}}),9);
  assert.equal((await factor("disable",{password,code:codes[1]})).status,200);
  assert.equal(await prisma.adminBackupCode.count({where:{adminId:a.id}}),0);
  assert.equal((await factor("setup",{password})).status,401);
});

test("immutable, byte-exact documents, separate events and consent version validation",async()=>{
 const {readFileSync}=await import("node:fs");
 const {createHash}=await import("node:crypto");
 for(const doc of await prisma.legalVersion.findMany({where:{id:{in:["privacy-4","rules-4","referral-consent-2","cookies-2","memo-1","consent-2"]}}})){
   const bytes=readFileSync("../site/"+doc.kind+".html");
   assert.equal(doc.content,bytes.toString());
   assert.equal(doc.sha256,createHash("sha256").update(bytes).digest("hex"));
 }
 const event=await prisma.consentEvent.findFirstOrThrow({where:{kind:"processing",status:"given",version:"consent-2"}});
 const d=await prisma.legalVersion.findUniqueOrThrow({where:{id:"consent-2"}});
 assert.equal(d.sha256,event.hash);
 await assert.rejects(prisma.legalVersion.update({where:{id:d.id},data:{revision:"bad"}}));
 await assert.rejects(prisma.consentEvent.delete({where:{id:event.id}}));
 const data={client_name:"fixture",client_phone:phone(76),start_at:time("10:30").toISOString(),
   max_id:"76",service_id:serviceId,policy_accepted:true};
 for(const more of [{},{consent_version:"old"},{consent_version:"consent-2",referrer_phone:phone(6)},
    {consent_version:"consent-2",policy_accepted:false}]){
   assert.equal((await call("/bookings","max",{...data,...more})).status,400);
 }
});

test("invitations, no sharing profiles across chat owners, monthly grant and duplicate suppression",async t=>{
 t.mock.method(globalThis,"fetch",async()=>Response.json({message:{body:{mid:"synthetic"}}}));
 const {invite,chatPrivacy}=await import("../src/services/privacy");
 const owner=await prisma.booking.findFirstOrThrow({where:{channel:"max",channelUserId:"6"}});
 const [code,again]=await Promise.all([invite(owner.clientId),invite(owner.clientId)]);
 assert.match(code!,/^LAVI-[A-F0-9]{16}$/);
 assert.equal(again,code);
 assert.ok((await chatPrivacy("max","6","code")).includes(code!));
 assert.ok(!(await chatPrivacy("vk","6","code")).includes(code!));
 assert.equal((await registerReferral(phone(6),phone(6))).ok,false);
 assert.equal((await Promise.all([registerReferral(phone(6),phone(94)),registerReferral(phone(6),phone(94))])).filter(x=>x.ok).length,1);
 const day=schedule.plus(date,14);
 await prisma.timeSlot.create({data:{masterId,startAt:time("09:00",day),endAt:time("19:00",day),status:"free"}});
 const make=(i:number,slot:string)=>booking.createClientBooking({...params(91,slot,day),telegramId:undefined,
   channel:"max",maxId:String(i),referralCode:code!});
 const row=await make(91,"10:00");
 const detail=await prisma.booking.findUniqueOrThrow({where:{id:row.id},include:{client:true}});
 const badge=(await discountInfoForBookings([detail])).get(row.id)!;
 assert.equal(badge.hasReferral,true);
 assert.ok(!("referredBy" in badge) && !("referredByName" in badge));
 assert.ok(!JSON.stringify(badge).includes(phone(6)));
 assert.equal((await prisma.referral.findUniqueOrThrow({where:{refereePhone:phone(91)}})).status,"pending");
 await booking.cancelBookingByExternalId({bookingId:row.id,externalId:"91",channel:"max"});
 const other=await make(92,"10:00");
 assert.notEqual(other.clientId,row.clientId);
 assert.equal((await booking.listClientBookings({channel:"max",externalId:"91"})).length,1);
 await booking.confirmBooking({bookingId:other.id,adminId:null,actor});
 await booking.markVisit({bookingId:other.id,actor,discount:"referee"});
 assert.equal(await prisma.referral.count({where:{refereePhone:phone(91),status:"granted"}}),1);
});

test("privacy admin boundary, review publication and withdrawal, request and supervised redaction",async()=>{
 const {dailyReview}=await import("../src/services/privacy");
 await dailyReview();await dailyReview();
 assert.equal(await prisma.privacyLog.count({where:{event:"preview"}}),1);
 const a=await prisma.admin.findFirstOrThrow({where:{login:"factor-test"}});
 const token=signAccessToken({login:a.login,sub:a.id,role:a.role,ver:a.tokenVersion});
 const post=(path:string,data:object)=>local(base+"/api/admin/privacy/"+path,{
 method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(data)});
 assert.equal((await call("/admin/privacy/overview","site",{})).status,401);
 const card=await prisma.client.create({data:{name:"fixture",phone:phone(93)}});
 const clientId=card.id;
 const view=await post("overview",{phone:phone(93)});
 assert.equal(view.status,200);assert.ok(!(await view.text()).includes(phone(93)));
 const lookup=async(search:string)=>await (await post("overview",{contacts:true,search})).json() as any;
 for(const term of ["FIXTurE",phone(93).slice(-4),"8 (000) 000-00-93"]){
   const data=await lookup(term);
   const person=data.clients.find((c:any)=>c.id===clientId);
   assert.equal(person?.name,"fixture");
   assert.equal(person?.phone,phone(93));
 }
 assert.equal((await post("overview",{contacts:true,search:"%"})).status,400);
 assert.equal((await post("overview",{contacts:true,search:"123"})).status,400);
 const review={date:new Date().toISOString(),text:"Синтетический текст",source:"VK",rank:1,status:"published",evidence:"doc-1"};
 assert.equal((await post("review",{...review,authorized:false})).status,400);
 assert.equal((await post("review",{...review,authorized:true})).status,200);
 const published=await call("/reviews");
 assert.deepEqual(Object.keys((await published.json() as any)[0]).sort(),["date","source","text"]);
 const rid=(await prisma.studioReview.findFirstOrThrow()).id;
 await post("review",{...review,review:rid,authorized:false,status:"withdrawn"});
 assert.deepEqual(await (await call("/reviews")).json(),[]);
 const dates={received:new Date().toISOString(),due:new Date(Date.now()+86400000).toISOString()};
 const correction=await (await post("case",{clientId,type:"correct",...dates})).json() as any;
 assert.equal((await post("resolve",{request:correction.id,name:"Тест",due:dates.due,result:"fulfilled",verified:true})).status,200);
 assert.equal((await prisma.client.findUniqueOrThrow({where:{id:clientId}})).name,"Тест");
 const req=await (await post("case",{clientId,type:"delete",...dates})).json() as any;
 const remove={clientId,request:req.id,verified:true,noHold:true,confirm:"СНЯТЬ "+clientId};
 assert.equal((await post("redact",remove)).status,403);
 assert.equal((await post("preview",{clientId})).status,200);
 const keeper=await prisma.client.create({data:{name:"Keeper",phone:phone(393),inviteCode:"LAVI-0000000000000393"}});
 const duplicate=await prisma.client.create({data:{name:"Fixture",phone:keeper.phone}});
 await prisma.referral.create({data:{referrerPhone:keeper.phone,refereePhone:phone(394)}});
 const cmd={clientId:duplicate.id,verified:true,noHold:true,confirm:"ДУБЛЬ "+duplicate.id};
 assert.equal((await post("duplicate",cmd)).status,403);
 process.env.PRIVACY_REDACT="manual";
 try{
   const own = await prisma.client.create({data:{name:"Test",phone:phone(397),maxId:"397",inviteCode:"LAVI-0000000000000397"}});
   const peer = await prisma.client.create({data:{name:"Other",phone:own.phone}});
   const retained = await prisma.referral.create({data:{referrerPhone:own.phone,refereePhone:phone(398)}});
   const reviewCard = async () => {
     const {at,proof} = await (await post("card-review",{clientId:own.id})).json() as any;
     return {clientId:own.id,at,proof,confirmed:true};
   };
   const first = await reviewCard();
   assert.equal((await post("erase-card",{...first,confirmed:false})).status,400);
   assert.equal((await post("erase-card",{...first,clientId:peer.id})).status,409);
   await prisma.client.update({where:{id:own.id},data:{name:"Changed"}});
   assert.equal((await post("erase-card",first)).status,409);
   await prisma.referralAccess.create({data:{ownerId:own.id,clientId:peer.id}});
   assert.equal((await post("erase-card",await reviewCard())).status,409);
   await prisma.referralAccess.delete({where:{clientId:peer.id}});
   assert.equal((await post("erase-card",await reviewCard())).status,200);
   const erased = await prisma.client.findUniqueOrThrow({where:{id:own.id}});
   assert.ok(erased.erasedAt && erased.phone!==own.phone && !erased.maxId && !erased.inviteCode);
   assert.deepEqual(await prisma.client.findUniqueOrThrow({where:{id:peer.id}}),peer);
   assert.deepEqual(await prisma.referral.findUniqueOrThrow({where:{id:retained.id}}),retained);
   const last = await (await post("card-review",{clientId:peer.id})).json() as any;
   const incoming = await prisma.referral.create({data:{referrerPhone:phone(399),refereePhone:peer.phone,
     status:"granted",firstVisitAt:new Date()}});
   const eraseLast = (r:any) => post("erase-card",{clientId:peer.id,confirmed:true,at:r.at,proof:r.proof});
   assert.equal((await eraseLast(last)).status,409);
   const fresh = await (await post("card-review",{clientId:peer.id})).json() as any;
   assert.equal((await eraseLast(fresh)).status,200);
   const gone = await prisma.client.findUniqueOrThrow({where:{id:peer.id}});
   assert.ok(gone.erasedAt && gone.phone!==peer.phone);
   assert.deepEqual(await prisma.referral.findUniqueOrThrow({where:{id:retained.id}}),{...retained,referrerPhone:gone.phone});
   assert.deepEqual(await prisma.referral.findUniqueOrThrow({where:{id:incoming.id}}),{...incoming,refereePhone:gone.phone});
   assert.equal(await prisma.referral.count({where:{OR:[{referrerPhone:peer.phone},{refereePhone:peer.phone}]}}),0);
   assert.equal((await post("duplicate",{...cmd,confirm:"ДУБЛЬ 0"})).status,400);
   assert.equal((await post("duplicate",{...cmd,noHold:false})).status,400);
   assert.equal((await post("duplicate",{...cmd,clientId:keeper.id,confirm:"ДУБЛЬ "+keeper.id})).status,409);
   const previewData=await (await post("preview",{clientId:duplicate.id})).json() as any;
   assert.equal(previewData.duplicateOnly,true);
   await prisma.client.update({where:{id:duplicate.id},data:{maxId:"393"}});
   assert.equal((await post("duplicate",cmd)).status,409);
   await prisma.client.update({where:{id:duplicate.id},data:{maxId:null}});
   assert.equal((await post("duplicate",cmd)).status,200);
   assert.ok((await prisma.client.findUniqueOrThrow({where:{id:duplicate.id}})).erasedAt);
   assert.equal((await prisma.client.findUniqueOrThrow({where:{id:keeper.id}})).inviteCode,keeper.inviteCode);
   assert.equal(await prisma.referral.count({where:{referrerPhone:keeper.phone}}),1);
   assert.equal((await post("redact",{...remove,noHold:false})).status,400);
   assert.equal((await post("redact",{...remove,confirm:"СНЯТЬ 0"})).status,400);
   assert.equal((await post("redact",remove)).status,200);
   assert.ok(!(await lookup(phone(93))).clients.some((c:any)=>c.id===clientId));
   assert.notEqual((await prisma.client.findUniqueOrThrow({where:{id:clientId}})).phone,card.phone);
 }finally{delete process.env.PRIVACY_REDACT}
 const event=await prisma.consentEvent.findFirstOrThrow({where:{kind:"processing",status:"given",version:"consent-2"}});
 const w=await (await post("case",{clientId:event.clientId,type:"withdraw",...dates})).json() as any;
 assert.equal((await post("resolve",{request:w.id,due:dates.due,result:"withdrawn",verified:true})).status,200);
 assert.equal(await prisma.consentEvent.count({where:{clientId:event.clientId,status:"withdrawn"}}),1);
});

test("reminders respect channel opt-out, concurrent workers, retries, moved time and cancellation",async t=>{
 const {chatPrivacy}=await import("../src/services/privacy");
 const {sendTodayReminders}=await import("../src/lib/clientNotifications");
 const now=new Date("2036-10-10T07:00:00Z");
 const startAt=new Date(+now+23.5*3600000);
 const client=await prisma.client.create({data:{phone:phone(97),name:actor}});
 const row=await prisma.booking.create({data:{serviceId,masterId,startAt,endAt:new Date(+startAt+3600000),
   clientId:client.id,channel:"max",channelUserId:"97",status:"confirmed",confirmedAt:new Date(+now-3600000)}});
 let calls=0;
 t.mock.method(globalThis,"fetch",async(path:string,opts:any)=>{
   calls++;assert.equal(new URL(path).hostname,new URL(config.max.apiBaseUrl).hostname);
   assert.ok(!opts.body.includes(client.phone));
   return calls===1?Response.json({success:false}):Response.json({message:{body:{mid:"1"}}});
 });
 await chatPrivacy("max","97","off");await sendTodayReminders(now);assert.equal(calls,0);
 await chatPrivacy("max","97","on");
 await Promise.all([sendTodayReminders(now),sendTodayReminders(now)]);
 await sendTodayReminders(new Date(+now+600000));await sendTodayReminders(new Date(+now+700000));
 assert.equal(calls,2);
 await sendTodayReminders(new Date(+startAt-3600000));assert.equal(calls,3);
 await prisma.booking.update({where:{id:row.id},data:{startAt:new Date(+startAt+60000)}});
 await sendTodayReminders(new Date(+startAt-3600000));assert.equal(calls,4);
 await prisma.booking.update({where:{id:row.id},data:{status:"cancelled",startAt}});
 await sendTodayReminders(new Date(+startAt-3600000));assert.equal(calls,4);
});

test("manual order, moving and returning a course session without exposing it through an unrelated chat",async()=>{
 const a=await prisma.admin.findFirstOrThrow();
 const d=schedule.plus(date,21);
 await prisma.timeSlot.create({data:{masterId,startAt:time("09:00",d),endAt:time("19:00",d),status:"free"}});
 const b=await booking.manualBooking({actor,adminId:a.id,masterId,serviceId,clientName:actor,clientPhone:phone(6),startAt:time("10:00",d)});
 const moved=await booking.rescheduleBooking({bookingId:b.id,targetStartAt:time("13:00",d),actor});
 assert.equal(+moved.startAt,+time("13:00",d));
 const courses=()=>booking.listClientCourses({channel:"max",externalId:"6"});
 const before=(await courses())[0].sessionsLeft;
 const race=await Promise.allSettled([1,2].map(()=>booking.markVisit({bookingId:b.id,actor,discount:null,useCourse:true})));
 assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
 assert.equal((await courses())[0].sessionsLeft,before-1);
 await booking.unmarkVisit({bookingId:b.id,actor});
 assert.equal((await courses())[0].sessionsLeft,before);
 assert.ok(!(await booking.listClientBookings({channel:"max",externalId:"6"})).some(x=>x.id===b.id));
});

async function joinFixture(clientId:number){
 const {authorizeInvite,programmeMenu}=await import("../src/services/invitations");
 const client=await prisma.client.findUniqueOrThrow({where:{id:clientId}});
 const channel=client.maxId?"max":"vk", user=client.maxId??client.vkId!;
 const existing=await authorizeInvite(clientId);
 const menu=await programmeMenu(channel,user);
 const join=menu.options?.find(o=>o.value.startsWith("invite:join:"));
 if(existing?.code){
   assert.equal(join,undefined);
   assert.ok(menu.text.includes(existing.code));
   return {code:existing.code};
 }
 assert.ok(join);
 const response=await programmeMenu(channel,user,join.value);
 const code=response.text.match(/LAVI-[0-9A-F]{16}/)?.[0];
 assert.ok(code);
 return {code};
}
async function inviteFixture(n:number,day:number,channel:"site"|"max"|"vk"="site"){
 const client=await prisma.client.create({data:{phone:phone(n),name:"Synthetic",maxId:channel==="max"?String(n):null,vkId:channel==="vk"?String(n):null}});
 const d=schedule.plus(date,day);
 return prisma.booking.create({data:{clientId:client.id,serviceId,masterId,startAt:time("10:00",d),
   endAt:time("11:00",d),channel,channelUserId:channel==="site"?null:String(n),status:"confirmed"}});
}
test("website cannot issue or recover invitations, verified bots share one code",async()=>{
 const {authorizeInvite,chatInvite,revokeInvite}=await import("../src/services/invitations");
 const a=await prisma.admin.findFirstOrThrow({where:{login:"factor-test"}});
 const auth=signAccessToken({login:a.login,sub:a.id,role:a.role,ver:a.tokenVersion});
 const post=(data:object)=>local(base+"/api/admin/privacy/code",{method:"POST",headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},body:JSON.stringify(data)});
 const b=await inviteFixture(111,50);
 await prisma.booking.update({where:{id:b.id},data:{status:"pending_confirmation",expiresAt:time("09:00",schedule.plus(date,50))}});
 assert.equal(await authorizeInvite(b.clientId),null);
 await booking.confirmBooking({bookingId:b.id,adminId:null,actor});
 const cmd={clientId:b.clientId,action:"ticket",verified:true};
 assert.equal((await call("/admin/privacy/code","site",cmd)).status,401);
 assert.equal((await post({...cmd,verified:false})).status,400);
 assert.equal((await post(cmd)).status,400);
 assert.equal((await post({...cmd,action:"join"})).status,400);
 const csrf=(await (await call("/csrf-token")).json() as any).csrf_token;
 const ticket="A".repeat(24);
 for(const data of [{ticket},{ticket,action:"join",accepted:true,version:"referral-consent-1"},{ticket,action:"leave",confirmed:true},{phone:phone(111)}]){
   const response=await call("/invitation","site",data,csrf);
   assert.equal(response.status,410);
   assert.doesNotMatch(await response.text(),/LAVI-/);
 }
 assert.equal((await authorizeInvite(b.clientId))?.code,null);
 assert.equal(await prisma.consentEvent.count({where:{clientId:b.clientId,kind:"referral_program"}}),0);
 const max=await inviteFixture(111,51,"max"),vk=await inviteFixture(111,52,"vk");
 assert.doesNotMatch(await chatInvite("max","111","code"),/LAVI-/);
 const result=await joinFixture(max.clientId);
 const links=await Promise.all([max,vk].map(row=>authorizeInvite(row.clientId,a.id)));
 assert.ok(links.every(l=>l?.code===result.code));
 assert.equal(await prisma.client.count({where:{phone:phone(111),inviteCode:{not:null}}}),1);
 assert.ok((await chatInvite("vk","111","share")).includes("#invite="+result.code));
 assert.ok(!(await chatInvite("max","112","code")).includes(result.code));
 assert.equal(await prisma.referralAccess.count({where:{ticketHash:{not:null}}}),0);
 await revokeInvite(vk.clientId,a.id);
 assert.ok(!(await chatInvite("vk","111","code")).includes(result.code));
});

test("actual referral result and replay, invalid code, first visit, bonus consumption, undo and cap",async t=>{
 t.mock.method(globalThis,"fetch",async()=>Response.json({message:{body:{mid:"demo"}}}));
 const {authorizeInvite,totals}=await import("../src/services/invitations");
 const {bonusWindowStart,VISIT_DISCOUNT_PERCENT}=await import("../src/lib/discounts");
 assert.equal(bonusWindowStart(new Date("2026-03-31T12:00:00+03:00")).toISOString(),"2026-02-28T09:00:00.000Z");
 assert.deepEqual(VISIT_DISCOUNT_PERCENT,{first_visit:10,referee:15,referrer_bonus:15});
 const owner=await inviteFixture(120,54,"max");
 const code=(await joinFixture(owner.clientId)).code;
 const {chatInvite}=await import("../src/services/invitations");
 assert.deepEqual(await registerReferral(phone(120),phone(120)),{ok:false,reason:"SELF"});
 const day=schedule.plus(date,56);
 await prisma.timeSlot.create({data:{masterId,startAt:time("09:00",day),endAt:time("19:00",day),status:"free"}});
 const body={service_id:serviceId,start_at:time("10:00",day).toISOString(),client_name:"Demo",client_phone:phone(121),
  max_id:"121",policy_accepted:true,consent_version:"consent-2",referral_code:code,idempotency_key:"invite-first"};
 const submit=async(data:object)=>{const r=await call("/bookings","max",data);assert.equal(r.status,201);return await r.json() as any;};
 const first=await submit(body);
 assert.equal(first.referral.recognised,true);
 assert.deepEqual((await submit(body)).referral,first.referral);
 assert.ok(!JSON.stringify(first).includes(phone(120)));
 const invalid=await submit({...body,max_id:"162",client_phone:phone(162),start_at:time("15:00",day).toISOString(),idempotency_key:"invite-bad",referral_code:"LAVI-0000000000000000"});
 assert.equal(invalid.referral.recognised,false);
 assert.equal((await totals(prisma,phone(120))).available,0);
 await booking.confirmBooking({bookingId:first.id,adminId:null,actor});
 const mark=(bookingId:number,discount:"referee"|"referrer_bonus")=>booking.markVisit({bookingId,actor,discount});
 assert.equal((await totals(prisma,phone(120))).available,0);
 const existing=await prisma.booking.findUniqueOrThrow({where:{id:first.id}});
 assert.equal(existing.inviteResult,"accepted");
 assert.equal((await authorizeInvite(existing.clientId))?.code,null);
 await mark(first.id,"referee");
 await assert.rejects(booking.adminCancelBooking({bookingId:first.id,actor}),{status:409});
 await assert.rejects(booking.rescheduleBooking({bookingId:first.id,actor,targetStartAt:time("12:00",day)}),{status:409});
 assert.equal((await totals(prisma,phone(120))).available,1);
 assert.match(await chatInvite("max","120","bonuses"),/Доступно: 1/);
 const cancelled=await inviteFixture(120,59,"site");
 const {discountInfoForBookings}=await import("../src/lib/discounts");
 const row=await prisma.booking.findUniqueOrThrow({where:{id:cancelled.id},include:{client:true}});
 const quote=(await discountInfoForBookings([row])).get(row.id)!;
 assert.equal(quote.options.find(o=>o.kind==="referrer_bonus")?.percent,15);
 await booking.adminCancelBooking({bookingId:cancelled.id,actor});
 assert.equal((await totals(prisma,phone(120))).available,1);
 const repeat=await inviteFixture(121,57,"vk");
 await assert.rejects(mark(repeat.id,"referee"),{status:409});
 const other=await inviteFixture(120,58);
 const spend=await Promise.allSettled([owner,other].map(r=>mark(r.id,"referrer_bonus")));
 assert.equal(spend.filter(r=>r.status==="fulfilled").length,1);
 assert.equal((await totals(prisma,phone(120))).used,1);
 assert.match(await chatInvite("max","120","bonuses"),/Доступно: 0/);
 await assert.rejects(booking.unmarkVisit({bookingId:first.id,actor}),{status:409});
 await booking.unmarkVisit({bookingId:spend[0].status==="fulfilled"?owner.id:other.id,actor});
 await booking.unmarkVisit({bookingId:first.id,actor});
 assert.equal((await totals(prisma,phone(120))).pending,1);
 await mark(first.id,"referee");
 const rows=await Promise.all([122,123,124].map(async n=>{
   const row=await inviteFixture(n,n);
   assert.equal((await registerReferral(phone(120),phone(n))).ok,true);
   return row;
 }));
 await Promise.all(rows.map(r=>mark(r.id,"referee")));
 const stat=await totals(prisma,phone(120));
 assert.deepEqual([stat.granted,stat.available,stat.pending,stat.visits],[3,3,0,4]);
 assert.deepEqual(await registerReferral(phone(120),phone(125)),{ok:false,reason:"LIMIT_REACHED"});
});

test("VK and MAX personal menu payloads and private actions with mock transport",async t=>{
 const {BookingConversation,MENU_ROWS}=await import("../src/services/bookingConversation");
 const {authorizeInvite}=await import("../src/services/invitations");
 const {vkSendMessage}=await import("../src/lib/vkApi");
 const {maxSendMessage}=await import("../src/lib/maxApi");
 const keyboards:any[]=[];
 t.mock.method(globalThis,"fetch",async(_url:string,o:any)=>{
  if(o.body instanceof URLSearchParams)keyboards.push(JSON.parse(o.body.get("keyboard")).buttons.flat().map((x:any)=>JSON.parse(x.action.payload).v));
  else keyboards.push(JSON.parse(o.body).attachments[0].payload.buttons.flat().map((x:any)=>x.payload));
  return Response.json({response:1,message:{body:{mid:"demo"}}});
 });
 assert.ok(MENU_ROWS.flat().includes("friends"));
 for(const channel of ["vk","max"] as const){
  config.channelApiKeysByName.set(channel,"synthetic");
  const b=await inviteFixture(150,channel==="vk"?150:151,channel);
  const own=await joinFixture(b.clientId);
  const bot=new BookingConversation(channel,"150");
  const [menu]=await bot.handleButton("menu:friends");
  const send=channel==="vk"?()=>vkSendMessage(150,menu.text,menu):()=>maxSendMessage("150",menu.text,menu);
  await send();
  assert.deepEqual(keyboards.at(-1),["invite:share","invite:bonuses","invite:rules","invite:stop","menu:book","menu:home"]);
  const plain=channel==="vk"?()=>vkSendMessage(150,"Test"):()=>maxSendMessage("150","Test");
  await plain();
  assert.deepEqual(keyboards.at(-1),["menu:home"]);
  const service={id:71,name:"Массаж спины",durationMinutes:40,price:"1400",kind:"single"};
  t.mock.method((bot as any).api,"get",async(path:string)=>path==="/services"?[service]:{});
  const [catalog]=await bot.selectDate("2030-01-02");
  const actions=catalog.rows!.flat();
  const back=actions.find(o=>o.label==="Спина и шея")!;
  const dates=actions.find(o=>o.label.includes("Назад к датам"))!;
  assert.notEqual(back.value,dates.value);
  const [items]=await bot.handleButton(back.value);
  assert.match(items.text,/Массаж спины/);
  assert.ok(items.rows!.flat().some(o=>o.value==="item:71"));
  await bot.handleButton("item:back");
  await bot.handleButton(dates.value);
  assert.equal(bot.step,"choose_date");
  const [home]=await bot.handleButton("menu:home");
  assert.equal(home.persistentKeyboard,true);
  assert.equal(bot.step,"idle");
  const text=async (action:string)=>(await bot.handleButton("invite:"+action))[0].text;
  assert.ok((await text("code")).includes(own!.code));
  assert.ok((await text("share")).includes("#invite="+own!.code));
  assert.ok(!(await text("bonuses")).includes(phone(150)));
  assert.match(await text("rules"),/15%/);
  const invitation = await text("share");
  assert.equal(await text("code"),invitation);
  assert.equal((invitation.match(/LAVI-[A-F0-9]{16}/g)||[]).length,1);
  assert.equal((await bot.handleButton("privacy:code"))[0].text,invitation);
  const oldTicket = await text("ticket");
  assert.doesNotMatch(oldTicket,/[0-9A-F]{24}|LAVI-/);
  assert.equal((await prisma.referralAccess.findUniqueOrThrow({where:{clientId:b.clientId}})).ticketHash,null);
 }
});

test("SmartCaptcha negative JSON fails closed even on HTTP 200",async t=>{
 const old=config.smartCaptchaServerKey;
 config.smartCaptchaServerKey="synthetic";
 t.after(()=>{config.smartCaptchaServerKey=old});
 t.mock.method(globalThis,"fetch",async()=>Response.json({status:"failed"}));
 assert.equal(await verifyCaptcha("synthetic-bad"),false);
});

test("operator verification is atomic and never enrolls a customer",async t=>{
 const {chatInvite,inspectInvite,revokeInvite,authorizeInvite}=await import("../src/services/invitations");
 const a=await prisma.admin.findFirstOrThrow({where:{login:"factor-test"}});
 const auth=signAccessToken({login:a.login,sub:a.id,role:a.role,ver:a.tokenVersion});
 const confirm=(id:number,verified?:unknown)=>local(base+"/api/admin/bookings/"+id+"/confirm",{
  method:"POST",headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},body:JSON.stringify({verified})});
 const messages:{text:string;keys:string[];to:string}[]=[];
 assert.equal(await chatInvite("vk","2000000001","code"),"Только личные сообщения");
 assert.equal(await chatInvite("max","-15","code"),"Только личные сообщения");
 let outage=false;
 t.mock.method(globalThis,"fetch",async(url:string,o:any)=>{
   if(outage)throw new Error("offline");
   const v=o.body instanceof URLSearchParams;
   const body=v?null:JSON.parse(o.body);
   messages.push({text:v?o.body.get("message"):body.text,
    to:v?o.body.get("peer_id"):new URL(url).searchParams.get("user_id"),
    keys:v?(JSON.parse(o.body.get("keyboard")||"{}").buttons||[]).flat().map((x:any)=>JSON.parse(x.action.payload).v):
      (body.attachments?.[0]?.payload.buttons||[]).flat().map((x:any)=>x.payload)});
   return Response.json({response:1,message:{body:{mid:"demo"}}});
 });
 const pending=async(n:number,day:number,ch:"max"|"vk"|"site",user=n)=>{
   const b=await inviteFixture(n,day,ch);
   await prisma.client.update({where:{id:b.clientId},data:{vkId:null,maxId:null}});
   return prisma.booking.update({where:{id:b.id},data:{status:"pending_confirmation",channelUserId:ch==="site"?null:String(user)}});
 };
 for(const [ch,n] of [["max",301],["vk",311]] as const){
   const b=await pending(n,n,ch);
   assert.equal((await confirm(b.id,"false")).status,400);
   const before=messages.length;
   const race=await Promise.all([confirm(b.id,true),confirm(b.id,true)]);
   assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
   assert.equal(messages.length,before+1);
   const m=messages.at(-1)!;
   assert.equal(m.to,String(n));
   assert.doesNotMatch(m.text,/LAVI-/);
   assert.equal((await inspectInvite(b.clientId,a.id))!.view.code,null);
   await assert.rejects(inspectInvite(b.clientId,a.id,true),{status:409});
   const {BookingConversation}=await import("../src/services/bookingConversation");
   config.channelApiKeysByName.set(ch,"synthetic");
   const bot=new BookingConversation(ch,String(n));
   const [offer]=await bot.handleButton("menu:friends");
   const yes=offer.options!.find(o=>o.value.startsWith("invite:join:"))!.value;
   await bot.handleButton("invite:later");
   assert.equal((await inspectInvite(b.clientId,a.id))!.view.code,null);
   const [accepted]=await bot.handleButton(yes);
   const own=(await inspectInvite(b.clientId,a.id))!.view;
   assert.ok(own.code && accepted.text.includes(own.code));
   await bot.handleButton(yes);
   assert.equal(own.membership.history.length,1);
   assert.equal(own.membership.history[0].channel,ch);
   assert.equal(own.channel,ch);
   assert.ok((await chatInvite(ch,String(n),"code")).includes("#invite="+own.code));
   assert.match(await chatInvite(ch,String(n),"bonuses"),/3 из 3/);
   const again=await pending(n,n+1,ch);
   assert.equal((await confirm(again.id)).status,200);
   assert.ok(!messages.at(-1)!.text.includes(own.code));
   assert.equal((await inspectInvite(again.clientId,a.id))!.view.code,own.code);
   const changed=await pending(n,n+2,ch,n+2);
   assert.equal((await confirm(changed.id,true)).status,409);
   assert.equal((await confirm(changed.id,false)).status,200);
   assert.ok(!(await chatInvite(ch,String(n+2),"code")).includes(own.code));
   const other=await pending(n+3,n+3,ch,n);
   assert.equal((await confirm(other.id,true)).status,409);
   await authorizeInvite(again.clientId,a.id);
   await revokeInvite(b.clientId,a.id);
   assert.equal(await inspectInvite(again.clientId,a.id),null);
   assert.ok(!(await chatInvite(ch,String(n),"code")).includes(own.code));
   const plain=await pending(n,n+4,ch);
   assert.equal((await confirm(plain.id)).status,200);
   assert.equal(await inspectInvite(plain.clientId,a.id),null);
   assert.equal((await authorizeInvite(b.clientId,a.id))!.code,own.code);
 }
 {
   const b=await inviteFixture(326,326,"vk");
   await joinFixture(b.clientId);
   const prior=messages.length;
   const resend=()=>local(base+"/api/admin/privacy/code",{method:"POST",headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},
     body:JSON.stringify({clientId:b.clientId,action:"resend",verified:true})});
   const sends=await Promise.all([resend(),resend()]);
   assert.deepEqual(sends.map(r=>r.status).sort(),[200,429]);
   assert.equal(messages.length,prior+1);
 }
 const site=await pending(330,330,"site");
 const count=messages.length;
 assert.equal((await confirm(site.id,true)).status,200);
 assert.equal(messages.length,count);
 assert.equal((await inspectInvite(site.clientId,a.id))!.view.channel,null);
 await assert.rejects(inspectInvite(site.clientId,a.id,true),{status:409});
 for (const [channel,n] of [["max",351],["vk",361]] as const) {
   const b = await pending(n,n,channel);
   assert.doesNotMatch(await chatInvite(channel,String(n),"code"), /LAVI-/);
   assert.equal((await confirm(b.id,false)).status,200);
   const code = (await prisma.client.findUniqueOrThrow({where:{id:b.clientId}})).inviteCode!;
   assert.equal(code,null);
   assert.doesNotMatch(messages.at(-1)!.text,/LAVI-/);
   assert.doesNotMatch(await chatInvite(channel,String(n),"share"),/LAVI-/);
   assert.equal(await prisma.referralAccess.findUnique({where:{clientId:b.clientId}}),null);
 }
 const oldCard=await inviteFixture(371,371,"max");
 const oldCode=await chatInvite("max","371","code");
 assert.doesNotMatch(oldCode,/LAVI-/);
 assert.equal(await chatInvite("max","371","code"),oldCode);
 assert.equal(await prisma.referralAccess.findUnique({where:{clientId:oldCard.clientId}}),null);
 const web=await pending(372,372,"site");
 assert.equal((await confirm(web.id,false)).status,200);
 const {siteBookingCode}=await import("../src/services/invitations");
 assert.equal(await siteBookingCode(web.id),null);
 assert.equal(await siteBookingCode(oldCard.id),null);
 const failed=await pending(341,341,"max");
 outage=true;
 assert.equal((await confirm(failed.id,true)).status,200);
 assert.equal((await inspectInvite(failed.clientId,a.id))?.view.code,null);
 assert.equal((await confirm(failed.id,true)).status,409);
});

test("legacy quarantine, concurrent consent, exit across channels and acknowledged withdrawal", async()=>{
 const {authorizeInvite,programmeMenu,chatInvite}=await import("../src/services/invitations");
 const {details}=await import("../src/services/referralConsent");
 const {applyVisitToReferrals}=await import("../src/lib/discounts");
 const a=await prisma.admin.findFirstOrThrow({where:{login:"factor-test"}});
 const auth=signAccessToken({login:a.login,sub:a.id,role:a.role,ver:a.tokenVersion});
 const b=await inviteFixture(451,451,"site"),m=await inviteFixture(451,452,"max"),v=await inviteFixture(451,453,"vk");
 const code="LAVI-0000000000000451", version="referral-consent-2";
 await prisma.client.update({where:{id:b.clientId},data:{inviteCode:code}});
 const history=()=>prisma.consentEvent.findMany({where:{kind:"referral_program",clientId:b.clientId},orderBy:{id:"asc"}});
 const menu=(action?:string)=>programmeMenu("max","451",action);
 const key=(msg:any,k:string)=>msg.options.find((o:any)=>o.value.startsWith("invite:"+k+":")).value;
 assert.equal((await details(prisma,b.clientId)).status,"Ожидает согласия");
 assert.equal((await registerReferral(phone(451),phone(452))).ok,false);
 assert.equal((await authorizeInvite(b.clientId,a.id))?.code,null);
 await authorizeInvite(m.clientId,a.id);
 await authorizeInvite(v.clientId,a.id);
 const vkYes=key(await programmeMenu("vk","451"),"join");
 const yes=key(await menu(),"join");
 await programmeMenu("vk","451",yes);
 await programmeMenu("max","452",yes);
 assert.equal((await history()).length,0);
 await Promise.all([menu(yes),menu(yes),programmeMenu("vk","451",vkYes)]);
 assert.equal((await history()).length,1);
 assert.equal((await history())[0].version,version);
 assert.ok((await chatInvite("vk","451","share")).includes(code));
 const f=await inviteFixture(452,454);
 assert.ok((await registerReferral(phone(451),phone(452))).ok);
 await prisma.referral.create({data:{referrerPhone:phone(451),refereePhone:phone(453),status:"granted",firstVisitAt:new Date()}});
 const exit=key(await menu("invite:stop"),"exit");
 await menu(exit);
 await menu(exit);
 await menu(yes);
 assert.deepEqual((await history()).map(h=>h.status),["given","withdrawn"]);
 assert.doesNotMatch(await chatInvite("vk","451","code"),/LAVI-/);
 assert.doesNotMatch(await chatInvite("max","451","bonuses"),/Доступно:/);
 assert.equal((await registerReferral(phone(451),phone(454))).ok,false);
 await menu(key(await menu(),"join"));
 await menu(exit);
 assert.equal((await history()).length,3);
 await prisma.$transaction(tx=>applyVisitToReferrals(tx,{id:f.id,visitedAt:new Date(),client:{phone:phone(452)}},"referee",true));
 assert.equal((await prisma.referral.findUniqueOrThrow({where:{refereePhone:phone(452)}})).status,"denied");
 const post=(requested:boolean)=>local(base+"/api/admin/privacy/code",{method:"POST",headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},
  body:JSON.stringify({clientId:v.clientId,action:"withdraw",verified:true,basis:"written",requested})});
 assert.equal((await post(false)).status,400);
 assert.equal((await post(true)).status,200);
 assert.equal((await history()).at(-1)?.action,"verified_request_written");
 assert.equal(await prisma.privacyRequest.count({where:{clientId:b.clientId,type:"withdraw_referral"}}),1);
 assert.equal(await prisma.privacyLog.count({where:{actor:a.id,subject:b.clientId,event:"referral_withdrawn"}}),1);
 await menu(key(await menu(),"join"));
 assert.ok((await chatInvite("vk","451","code")).includes(code));
 await menu(key(await menu("invite:stop"),"exit"));
 assert.equal((await history()).at(-1)?.channel,"max");
 assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:b.id}})).status,"confirmed");
 assert.equal(await prisma.referral.count({where:{referrerPhone:phone(451),status:"granted",bonusUsedAt:null}}),1);
});

test("phone order applies a requested friend's discount independently of enrollment",async()=>{
 const a=await prisma.admin.findFirstOrThrow();
 const owner=await inviteFixture(461,461,"max");
 const {code}=await joinFixture(owner.clientId);
 const d=schedule.plus(date,25);
 await prisma.timeSlot.create({data:{masterId,startAt:time("09:00",d),endAt:time("19:00",d),status:"free"}});
 const row=await booking.manualBooking({actor,adminId:a.id,masterId,serviceId,clientName:actor,clientPhone:phone(462),startAt:time("10:00",d),requestedInvitation:code});
 assert.equal(row.inviteResult,"accepted");
 assert.equal((await prisma.client.findUniqueOrThrow({where:{id:row.clientId}})).inviteCode,null);
 assert.equal(await prisma.consentEvent.count({where:{clientId:row.clientId,kind:"referral_program"}}),0);
 assert.equal(await prisma.privacyLog.count({where:{subject:row.clientId,event:"friend_code_requested"}}),1);
});

test("prior site consent preserves the same code in a verified chat without a new opt-in",async()=>{
 const {authorizeInvite,chatInvite}=await import("../src/services/invitations");
 const owner=await inviteFixture(581,581);
 const chat=await inviteFixture(581,582,"vk");
 const code="LAVI-0000000000000581";
 await prisma.client.update({where:{id:owner.clientId},data:{inviteCode:code}});
 const doc=await prisma.legalVersion.findUniqueOrThrow({where:{id:"referral-consent-1"}});
 await prisma.consentEvent.create({data:{clientId:owner.clientId,kind:"referral_program",status:"given",version:doc.id,hash:doc.sha256,channel:"site",action:"ticket_checkbox_submit"}});
 assert.doesNotMatch(await chatInvite("vk","581","code"),/LAVI-/);
 await authorizeInvite(chat.clientId);
 assert.ok((await chatInvite("vk","581","code")).includes(code));
 assert.equal(await prisma.consentEvent.count({where:{clientId:owner.clientId,kind:"referral_program"}}),1);
});
