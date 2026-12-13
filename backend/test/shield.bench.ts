import { performance } from "node:perf_hooks";
import { prisma } from "../src/db";
import { observe } from "../src/lib/incidents";
import { inspect } from "../src/lib/botGuard";
import { checkProvider } from "../src/lib/providerChecks";
import { config } from "../src/config";
import { findAvailableStartTimes } from "../src/services/slotBooking";

async function main() {
  const url = new URL(config.databaseUrl);
  if (!/^\/shield_test_\d+$/.test(url.pathname) || url.hostname !== "127.0.0.1")
    throw Error("Local synthetic fixture only");
  const master = await prisma.master.findFirstOrThrow();
  const service = await prisma.service.findFirstOrThrow();
  const day = await prisma.timeSlot.findFirstOrThrow();
  const slots = () =>
    findAvailableStartTimes({
      masterId: master.id,
      serviceId: service.id,
      date: day.startAt.toISOString().slice(0, 10),
    });
  const counts = { tg: 0, max: 0, vk: 0 };
  Object.assign(process.env, {
    SHIELD_MAX_ID: "42",
    SHIELD_MAX_WEBHOOK: "https://example.invalid/max",
    SHIELD_VK_WEBHOOK: "https://example.invalid/vk",
  });
  Object.assign(config.vk, { groupId: 42, groupToken: "synthetic", secretKey: "synthetic" });
  config.max.botToken = "synthetic";
  let down = false;
  globalThis.fetch = async (input) => {
    const path = String(input);
    counts[path.includes("telegram.org") ? "tg" : path.includes("vk.com") ? "vk" : "max"]++;
    if (down) throw Error("offline");
    return Response.json(
      path.endsWith("getMe")
        ? { ok: true, result: { is_bot: true, id: 42 } }
        : path.endsWith("getWebhookInfo")
          ? { ok: true, result: { url: "" } }
          : path.endsWith("/me")
            ? { user_id: 42, is_bot: true }
            : path.endsWith("/subscriptions")
              ? { subscriptions: [{ url: "https://example.invalid/max" }] }
              : path.endsWith("getById")
                ? { response: { groups: [{ id: 42 }] } }
                : {
                    response: {
                      items: [{ url: "https://example.invalid/vk", secret_key: "synthetic", status: "ok" }],
                    },
                  },
    );
  };
  const measure = async (label: string, fn: () => Promise<unknown>) => {
    const statements = async () =>
      Number(
        (
          await prisma.$queryRaw<
            { n: bigint }[]
          >`SELECT sum(calls)::bigint n FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())`
        )[0].n,
      );
    const queries = await statements();
    const ms = [],
      start = process.cpuUsage(),
      mem = process.memoryUsage().rss;
    for (let i = 0; i < 30; i++) {
      const before = performance.now();
      await fn();
      ms.push(performance.now() - before);
    }
    const cpu = process.cpuUsage(start);
    ms.sort((a, b) => a - b);
    console.log(label, {
      sqlCalls: (await statements()) - queries - 1,
      median: ms[15],
      p95: ms[28],
      cpuMs: (cpu.user + cpu.system) / 1000,
      rssDelta: process.memoryUsage().rss - mem,
      ...counts,
    });
    counts.tg = counts.vk = counts.max = 0;
  };
  const cycle = () =>
    Promise.all(
      ["admin", "client", "max", "vk"].map(async (s) => {
        const state = s === "max" || s === "vk" ? await checkProvider(s) : await inspect("fake", "42");
        return observe("bench-" + s, state);
      }),
    );
  await cycle();
  await slots();
  counts.tg = counts.vk = counts.max = 0;
  await measure("slots", slots);
  await measure("checks", cycle);
  await measure("slots during checks", async () => {
    void cycle().catch(() => (process.exitCode = 1));
    await slots();
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  down = true;
  await measure("offline", cycle);
}
main().finally(() => prisma.$disconnect());
