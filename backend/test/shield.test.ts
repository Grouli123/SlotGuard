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
  Object.assign(process.env, {
    SHIELD_RESEND_KEY: "synthetic",
    SHIELD_FROM: "from@example.invalid",
    SHIELD_TO: "ops@example.invalid",
  });
  delete process.env.SHIELD_TEST_TO;
  assert.equal(await sendEmail("test", "test", true), false);
  process.env.SHIELD_TEST_TO = "test@example.invalid";
  t.mock.method(globalThis, "fetch", async (_: string, options: any) => {
    assert.deepEqual(JSON.parse(options.body).to, ["test@example.invalid"]);
    return Response.json({ id: "accepted" });
  });
  assert.equal(await sendEmail("test", "test", true), true);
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
