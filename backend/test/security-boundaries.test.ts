import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { runtimeUrl } from "../src/db";
import { isRussianPhone, isPhone, normalizePhone } from "../src/lib/phone";
import { registerLoginFailure, registerLoginSuccess, loginLockedMinutes } from "../src/lib/loginGuard";

test("runtime pool reserves capacity without changing explicit options", () => {
  const base = "postgresql://sg_runtime:test%2Bfixture@127.0.0.1:5432/shield_test";
  assert.equal(runtimeUrl(base), base + "?connection_limit=5");
  assert.equal(runtimeUrl(base + "?schema=public"), base + "?schema=public&connection_limit=5");
  assert.equal(runtimeUrl(base + "?connection_limit=3"), base + "?connection_limit=3");
  const other = base.replace("sg_runtime", "migration");
  assert.equal(runtimeUrl(other), other);
});

test("Russian formatting, international manual entry and malformed numbers", () => {
  const digits = "9" + "0".repeat(9);
  for (const entry of ["+7" + digits, "8 (900) 000-00-00", digits, "+7\u00a0(900) 000 00 00"]) {
    assert.ok(isRussianPhone(entry));
    assert.equal(normalizePhone(entry), "+7" + digits);
  }
  for (const entry of [
    "7" + digits + "abc",
    "7" + digits + "\n",
    "++7" + digits,
    "+7" + digits + "0",
    "()-----",
    "8(9000000000",
    "7+9000000000",
    "7)900(0000000",
  ]) {
    assert.equal(isRussianPhone(entry), false);
    assert.equal(isPhone(entry), false);
  }
  assert.ok(isPhone("+44 000 000 0000"));
  assert.equal(isRussianPhone("+44 000 000 0000"), false);
});

test("login guard shares the lock across case variants, then expires", (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const name = "guard-fixture";
  for (let n = 0; n < 5; n++) registerLoginFailure(name);
  assert.equal(loginLockedMinutes(name.toUpperCase()), 15);
  now += 900001;
  assert.equal(loginLockedMinutes(name), 0);
  registerLoginFailure(name);
  assert.equal(loginLockedMinutes(name), 0);
  registerLoginSuccess(name);
});

const site = (path: string) => readFileSync("../site/" + path, "utf8");
test("bundled site refuses cross-origin API before sending data or requesting policy", async () => {
  for (const [configured, expected] of [
    ["/api", "https://studio.invalid/api"],
    ["https://studio.invalid/api/", "https://studio.invalid/api"],
    ["https://outside.invalid/api", ""],
    ["http://studio.invalid/api", ""],
    ["https://studio.invalid/api?test=1", ""],
  ]) {
    const root = { dataset: { apiBase: configured } };
    const requests: string[] = [];
    const context: any = {
      URL,
      location: new URL("https://studio.invalid/"),
      window: {},
      document: { querySelector: () => root, querySelectorAll: () => [root] },
      fetch: async (url: string) => {
        requests.push(url);
        return Response.json({ captcha: true });
      },
    };
    runInNewContext(site("policy.js"), context);
    const policy = await context.window.slotGuardPolicy;
    assert.equal(root.dataset.apiBase, expected);
    assert.deepEqual(requests, expected ? [expected + "/browser-policy"] : []);
    assert.equal(!!policy.captcha, !!expected);
  }
});

test("catalog photo rendering uses fixed classes and templates, never markup from API", () => {
  const script = site("site.js");
  const context: any = {
    SERVICE_IMAGES: {},
    PHOTO_BAND_SVG: { manual: "manual-svg", apparatus: "apparatus-svg" },
  };
  runInNewContext(
    script.slice(script.indexOf("  function categoryOf"), script.indexOf("  function makeButton")),
    context,
  );
  for (const category of ["unknown", "constructor", "manual", "apparatus"]) {
    const seen: string[] = [];
    const holder = {
      classList: { add: (name: string) => seen.push(name) },
      insertAdjacentHTML: (_: string, markup: string) => seen.push(markup),
    };
    const service = { category, name: "constructor" };
    context.fillPhoto(holder, service, context.imageFor(service));
    const expected = category === "apparatus" ? "apparatus" : "manual";
    assert.deepEqual(seen, ["service-photo--" + expected, expected + "-svg"]);
  }
  assert.doesNotMatch(site("widget/slotguard-widget.js"), /innerHTML|insertAdjacentHTML/);
});

test("only supported channels can receive distinct API credentials", async () => {
  const { parseChannelKeys } = await import("../src/config");
  assert.throws(() => parseChannelKeys("site:synthetic,max:synthetic"), /distinct/);
  const keys = parseChannelKeys("site:synthetic,phone:test,unsupported:other");
  assert.deepEqual([...keys], [["synthetic", "site"]]);
});
