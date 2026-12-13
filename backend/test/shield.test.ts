import test from "node:test";
import assert from "node:assert/strict";
import { replayCache } from "../src/lib/replay";
import { classify, inspect, recordPoll, snapshot } from "../src/lib/botGuard";
import { safeEqual } from "../src/lib/secureCompare";

test("bounded replay window separates channels", () => {
  const seen = replayCache(2, 100);
  assert.equal(seen("vk", "a", 1), false);
  assert.equal(seen("vk", "a", 2), true);
  assert.equal(seen("max", "a", 3), false);
  assert.equal(seen("vk", "a", 101), false);
  assert.equal(seen("vk", undefined), false);
});
test("no missing or malformed webhook secrets", () => {
  for (const value of [undefined, null, {}, "", "wrong"]) assert.equal(safeEqual(value,"test"),false);
  assert.equal(safeEqual("test","test"),true);
});
test("heartbeat ages out and rejects invalid data", () => {
  assert.equal(snapshot()[1].polling.state,"unknown");
  assert.equal(recordPoll("client","invalid" as never),false);
  recordPoll("client","ok");
  assert.equal(snapshot()[1].polling.state,"ok");
  assert.equal(snapshot(Date.now()+101000)[1].polling.state,"stale");
});
test("polling errors remain distinct", () => {
  assert.deepEqual([0,401,403,409,429,500].map(classify),
    ["network","unauthorized","forbidden","conflict","limited","error"]);
});
test("read-only Telegram probes with synthetic responses", async t => {
  const calls: string[] = [];
  let url = "";
  t.mock.method(globalThis,"fetch",async (path:string) => {
    const method = path.split("/").pop()!;
    calls.push(method);
    return Response.json({ok:true,result:method === "getMe" ? {id:42,is_bot:true} : {url}});
  });
  assert.equal(await inspect("fake","42"),"ok");
  assert.deepEqual(calls,["getMe","getWebhookInfo"]);
  assert.equal(await inspect("fake","41"),"identity");
  assert.equal(await inspect("fake"),"unverified");
  url = "https://example.invalid";
  assert.equal(await inspect("fake","42"),"webhook");
});

test("local API enforces channel separation and protects health details", async t => {
  const { config } = await import("../src/config");
  config.channelApiKeys.set("test-site","site");
  config.channelApiKeys.set("test-tg","telegram");
  const { createApp } = await import("../src/app");
  const server = createApp().listen(0,"127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise(resolve => server.once("listening",resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  assert.equal((await fetch(base+"/api/admin/shield")).status,401);
  for (const [key,status] of [["test-site",403],["test-tg",204]] as const) {
    const res = await fetch(base+"/api/bot-heartbeat",{method:"POST",
      headers:{"X-Api-Key":key,"Content-Type":"application/json"},body:'{"state":"ok"}'});
    assert.equal(res.status,status);
  }
});

test("alerts suppress repeats and notify on recovery using mock MAX", async t => {
  const { config } = await import("../src/config");
  const { alert } = await import("../src/lib/shieldAlert");
  process.env.SHIELD_MAX_ADMIN_ID = "123";
  config.max.botToken = "synthetic";
  const mock = t.mock.method(globalThis,"fetch",async () => Response.json({message:{body:{mid:"test"}}}));
  await alert("test","network",0);
  await alert("test","network",90000);
  await alert("test","ok",100000);
  assert.equal(mock.mock.callCount(),2);
});
