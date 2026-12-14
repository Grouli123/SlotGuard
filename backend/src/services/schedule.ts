import {safeError} from "../lib/processSafety";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { writeAudit } from "../lib/audit";
import { HttpError } from "../lib/httpError";
import { lockMaster, checkClosure } from "./slotBooking";

type Tx = Prisma.TransactionClient;
type Range = { startAt: Date; endAt: Date };
export const id = z.number().int().positive().max(2147483647);
export const day = z.string().date().regex(/^20/);
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const pattern = z
  .object({
    masterId: id,
    date: day,
    days: z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30), z.literal(90)]),
    week: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    start: clock,
    end: clock,
    lunch: z.tuple([clock, clock]).optional(),
    exclude: z.tuple([day, day]).optional(),
    auto: z.boolean(),
  })
  .strict()
  .refine(
    (p) =>
      p.start < p.end &&
      (!p.lunch || (p.start < p.lunch[0] && p.lunch[0] < p.lunch[1] && p.lunch[1] < p.end)) &&
      (!p.exclude || p.exclude[0] <= p.exclude[1]) &&
      (!p.auto || p.days > 1),
    "Проверьте интервалы расписания",
  );
type Pattern = z.infer<typeof pattern>;
export const closure = z
  .object({ masterId: id, from: day, to: day, hours: z.tuple([clock, clock]).optional() })
  .strict()
  .refine(
    (p) =>
      day.safeParse(p.from).success &&
      p.from <= p.to &&
      p.to < plus(p.from, 366) &&
      (!p.hours || (p.from === p.to && p.hours[0] < p.hours[1])),
    "Проверьте даты и время закрытия",
  );

export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date());
}
export function plus(date: string, n: number) {
  const d = new Date(date + "T12:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function at(date: string, time = "00:00") {
  return new Date(date + "T" + time + ":00");
}
export function windows(p: Pattern, from: string, until: string) {
  const ranges: Range[] = [];
  for (let d = from; d < until; d = plus(d, 1)) {
    if (
      !p.week.includes((new Date(d + "T12:00Z").getUTCDay() + 6) % 7) ||
      (p.exclude && d >= p.exclude[0] && d <= p.exclude[1])
    )
      continue;
    for (const [a, b] of p.lunch
      ? [
          [p.start, p.lunch[0]],
          [p.lunch[1], p.end],
        ]
      : [[p.start, p.end]])
      ranges.push({ startAt: at(d, a), endAt: at(d, b) });
  }
  return ranges;
}
export function subtract(r: Range, cut: Range): Range[] {
  if (r.endAt <= cut.startAt || r.startAt >= cut.endAt) return [r];
  const parts = [];
  if (r.startAt < cut.startAt) parts.push({ startAt: r.startAt, endAt: cut.startAt });
  if (r.endAt > cut.endAt) parts.push({ startAt: cut.endAt, endAt: r.endAt });
  return parts;
}
async function generate(tx: Tx, p: Pattern, from: string, until: string) {
  const masterId = p.masterId;
  const where = { masterId, startAt: { lt: at(until) }, endAt: { gt: at(from) } };
  const existing = await tx.timeSlot.findMany({ where });
  const cuts = await tx.scheduleClosure.findMany({ where });
  const data = [];
  let skipped = 0;
  for (const r of windows(p, from, until)) {
    const parts = cuts.reduce<Range[]>((rs, c) => rs.flatMap((x) => subtract(x, c)), [r]);
    if (!parts.length) skipped++;
    for (const part of parts) {
      if (existing.some((w) => w.startAt < part.endAt && w.endAt > part.startAt)) skipped++;
      else data.push({ ...part, masterId });
    }
  }
  if (data.length) await tx.timeSlot.createMany({ data });
  return { created: data.length, skipped };
}
async function active(tx: Tx, masterId: number) {
  await lockMaster(tx, masterId);
  if (!(await tx.master.findFirst({ where: { id: masterId, isActive: true } })))
    throw new HttpError(409, "Мастер неактивен");
}
export function openSchedule(p: Pattern, actor: string) {
  return prisma.$transaction(async (tx) => {
    await active(tx, p.masterId);
    if (p.date < today()) throw new HttpError(400, "Дата уже прошла");
    const nextDate = plus(p.date, p.days);
    const result = await generate(tx, p, p.date, nextDate);
    if (p.auto) {
      const data = { pattern: p, nextDate };
      await tx.scheduleRule.upsert({
        where: { masterId: p.masterId },
        create: { masterId: p.masterId, ...data },
        update: data,
      });
    }
    await writeAudit(tx, {
      entityType: "master",
      entityId: p.masterId,
      actor,
      action: "schedule_open",
      details: { ...p, ...result },
    });
    return result;
  });
}
export async function extendSchedules(now = today()) {
  const rules = await prisma.scheduleRule.findMany({
    where: { master: { isActive: true } },
    select: { masterId: true },
  });
  for (const { masterId } of rules) {
    try {
      await prisma.$transaction(async (tx) => {
        await active(tx, masterId);
        const rule = await tx.scheduleRule.findUnique({ where: { masterId } });
        if (!rule) return;
        const p = pattern.parse(rule.pattern);
        if (masterId !== p.masterId || !p.auto) throw new Error("Invalid schedule rule");
        const until = plus(now, p.days);
        if (rule.nextDate >= until) return;
        const from = rule.nextDate < now ? now : rule.nextDate;
        const result = await generate(tx, p, from, until);
        await tx.scheduleRule.update({ where: { masterId }, data: { nextDate: until } });
        await writeAudit(tx, {
          entityType: "master",
          entityId: masterId,
          actor: "system:scheduler",
          action: "schedule_extended",
          details: { from, until, ...result },
        });
      });
    } catch (err) {
      safeError("schedule");
    }
  }
}
export function closeSchedule(p: z.infer<typeof closure>, actor: string) {
  return prisma.$transaction(async (tx) => {
    const { masterId } = p;
    await active(tx, masterId);
    if (p.from < today()) throw new HttpError(400, "Дата уже прошла");
    const startAt = at(p.from, p.hours?.[0]),
      endAt = p.hours ? at(p.to, p.hours[1]) : at(plus(p.to, 1));
    await checkClosure(tx, masterId, startAt, endAt);
    const where = { masterId, startAt: { lt: endAt }, endAt: { gt: startAt } };
    const slots = await tx.timeSlot.findMany({ where: { ...where, status: "free" } });
    const cut = await tx.scheduleClosure.create({ data: { masterId, startAt, endAt } });
    const parts = slots.flatMap((w) =>
      subtract(w, cut).map((r) => ({ ...r, masterId, createdByChannel: w.createdByChannel })),
    );
    await tx.timeSlot.deleteMany({ where: { id: { in: slots.map((w) => w.id) } } });
    if (parts.length) await tx.timeSlot.createMany({ data: parts });
    await writeAudit(tx, {
      entityType: "master",
      entityId: masterId,
      actor,
      action: "schedule_closed",
      details: { ...p, id: cut.id },
    });
    return cut;
  });
}
export function removeSetting(masterId: number, closureId: number | undefined, actor: string) {
  return prisma.$transaction(async (tx) => {
    await lockMaster(tx, masterId);
    if (closureId) await tx.scheduleClosure.deleteMany({ where: { masterId, id: closureId } });
    else await tx.scheduleRule.deleteMany({ where: { masterId } });
    await writeAudit(tx, {
      entityType: "master",
      entityId: masterId,
      actor,
      action: closureId ? "closure_removed" : "extension_disabled",
      details: { closureId },
    });
  });
}
