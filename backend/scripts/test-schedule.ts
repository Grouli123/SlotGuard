// Run only against an empty, migrated, disposable local database.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { config } from "../src/config";
import { signAccessToken } from "../src/lib/jwt";
import { extendSchedules, pattern, plus, today, windows } from "../src/services/schedule";

async function main() {
  const url = new URL(config.databaseUrl);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.searchParams.get("schema"), "schedule_test");
  assert.equal(await prisma.master.count(), 0, "Use a fresh schedule_test schema");
  const channels = ["site", "telegram", "max", "vk"];
  for (const c of channels) config.channelApiKeys.set("test-" + c, c);
  const server = createApp().listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = "http://127.0.0.1:" + addr.port + "/api";
    const admin = await prisma.admin.create({ data: { login: "schedule_test", passwordHash: "disabled" } });
    const token = signAccessToken({
      sub: admin.id,
      login: admin.login,
      role: admin.role,
      ver: admin.tokenVersion,
    });
    async function request(path: string, body?: object, status = 200, method = body ? "POST" : "GET") {
      const res = await fetch(base + "/admin/" + path, {
        method,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      assert.equal(res.status, status, path + " " + text);
      return text ? JSON.parse(text) : null;
    }
    const { id: masterId } = await prisma.master.create({ data: { name: "Test" } });
    const { id: serviceId } = await prisma.service.create({
      data: { name: "Test", durationMinutes: 30, price: 100 },
    });
    const date = plus(today(), 3);
    const next = plus(date, 1);
    const p = {
      masterId,
      date,
      days: 7,
      week: [0, 1, 2, 3, 4, 5, 6],
      start: "09:00",
      end: "19:00",
      lunch: ["13:00", "14:00"],
      auto: true,
    };
    assert.equal((await fetch(base + "/admin/schedule/open", { method: "POST" })).status, 401);
    for (const invalid of [
      { date: "2028-02-31" },
      { days: 8 },
      { week: [] },
      { lunch: ["14:00", "12:00"] },
      { end: "25:00" },
    ])
      await request("schedule/open", { ...p, ...invalid }, 400);
    await request("schedule/close", { masterId, from: "", to: date }, 400);
    for (const days of [7, 14, 30, 90]) {
      const plan = pattern.parse({ ...p, days });
      assert.equal(windows(plan, date, plus(date, days)).length, days * 2);
    }
    assert.equal(
      windows(
        pattern.parse({ ...p, week: [0, 1, 2, 3, 4], exclude: ["2028-02-29", "2028-02-29"] }),
        "2028-02-28",
        "2028-03-06",
      ).length,
      8,
    );
    const opens = await Promise.all([request("schedule/open", p), request("schedule/open", p)]);
    assert.equal(opens[0].created + opens[1].created, 14);
    await request("schedule/close", { masterId, from: date, to: date, hours: ["10:00", "11:00"] });
    const vacation = await request("schedule/close", { masterId, from: next, to: plus(date, 2) });
    await request("slots/generate", { master_id: masterId, date: next }, 409);
    assert.equal((await request("schedule/open", p)).created, 0);
    let reference;
    for (const channel of channels) {
      async function read(path: string) {
        const response = await fetch(base + path, { headers: { "X-Api-Key": "test-" + channel } });
        assert.equal(response.status, 200, path);
        return response.json();
      }
      const range = "?from=" + date + "&to=" + plus(date, 3);
      const slots = await read("/slots?date=" + date + "&service_id=" + serviceId);
      assert(slots.length > 0);
      if (reference) assert.deepEqual(slots, reference);
      reference = slots;
      for (const slot of slots) {
        const t = new Date(slot.startAt);
        const min = t.getHours() * 60 + t.getMinutes();
        for (const h of [10, 13])
          assert(
            min + 30 + config.bookingPostBufferMinutes <= h * 60 ||
              min - config.bookingPreBufferMinutes >= (h + 1) * 60,
          );
      }
      assert.deepEqual(await read("/availability-days" + range), { [date]: true });
      assert.deepEqual(await read("/availability" + range + "&service_id=" + serviceId), {
        [date]: slots.length,
      });
    }
    const client = await prisma.client.create({ data: { name: "Test", phone: "000" } });
    const booking = await prisma.booking.create({
      data: {
        masterId,
        clientId: client.id,
        serviceId,
        channel: "max",
        status: "confirmed",
        startAt: new Date(date + "T15:00"),
        endAt: new Date(date + "T15:30"),
      },
    });
    await request("schedule/close", { masterId, from: date, to: date, hours: ["15:35", "16:00"] }, 409);
    await request("slots/block", { master_id: masterId, from: date + "T15:10", to: date + "T15:20" }, 409);
    assert.deepEqual(await prisma.booking.findUnique({ where: { id: booking.id } }), booking);
    const future = plus(date, 7);
    await request("schedule/close", { masterId, from: future, to: future });
    await Promise.all([extendSchedules(plus(date, 2)), extendSchedules(plus(date, 2))]);
    assert.equal(
      await prisma.timeSlot.count({ where: { startAt: { gte: new Date(future + "T00:00") } } }),
      2,
    );
    assert.equal((await request("schedule/" + masterId)).rule.nextDate, plus(date, 9));
    await request("schedule/" + masterId + "/closures/" + vacation.id, undefined, 204, "DELETE");
    await request("schedule/" + masterId + "/rule", undefined, 204, "DELETE");
    assert.equal((await request("schedule/" + masterId)).rule, null);
    console.log("Schedule API, booking protection, concurrency, renewal and four channels OK");
  } finally {
    server.close();
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
