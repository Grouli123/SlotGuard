import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";
import { maxSendMessage } from "./maxApi";

export function channels() {
  const valid = (s?: string) => Boolean(s && /^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(s));
  return {
    max: Boolean(config.max.botToken && /^[1-9]\d{0,18}$/.test(process.env.SHIELD_MAX_ADMIN_ID || "")),
    email: Boolean(
      process.env.SHIELD_RESEND_KEY && valid(process.env.SHIELD_FROM) && valid(process.env.SHIELD_TO),
    ),
  };
}

async function queue(tx: Prisma.TransactionClient, incidentId: string, phase: string) {
  const data = Object.entries(channels())
    .filter(([, enabled]) => enabled)
    .map(([channel]) => ({ channel, phase, incidentId }));
  if (data.length) await tx.shieldDelivery.createMany({ data, skipDuplicates: true });
}

export async function observe(source: string, state: string, at = new Date()) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7281,hashtext(${source}))`;
    const current = await tx.shieldReading.findUnique({ where: { source } });
    if (
      current &&
      (current.checkedAt > at ||
        (current.checkedAt.getTime() === +at && source.endsWith("-poll") && current.state === state))
    )
      return;
    const data = { state, checkedAt: at, successAt: state === "ok" ? at : undefined };
    await tx.shieldReading.upsert({ where: { source }, create: { source, ...data }, update: data });
    const old = await tx.shieldIncident.findUnique({ where: { openKey: source } });
    if (state === "ok") {
      if (!old) return;
      await tx.shieldIncident.update({
        where: { id: old.id },
        data: { status: "recovered", recoveredAt: at, openKey: null },
      });
      await tx.shieldDelivery.updateMany({
        where: { incidentId: old.id, state: "queued" },
        data: { state: "superseded" },
      });
      await queue(tx, old.id, "recovered");
      return;
    }
    const severity = ["identity", "unauthorized", "webhook", "failed"].includes(state) ? "critical" : "warning";
    if (old && old.kind === state) {
      await tx.shieldIncident.update({ where: { id: old.id }, data: { lastAt: at, repeats: { increment: 1 } } });
      return;
    }
    if (old) {
      await tx.shieldIncident.update({ where: { id: old.id }, data: { status: "changed", openKey: null } });
      await tx.shieldDelivery.updateMany({
        where: { incidentId: old.id, state: "queued" },
        data: { state: "superseded" },
      });
    }
    const incident = await tx.shieldIncident.create({
      data: { openKey: source, source, kind: state, severity, firstAt: at, lastAt: at },
    });
    await queue(tx, incident.id, "open");
  });
}

export async function sendEmail(text: string, id: string, test = false) {
  const to = test ? process.env.SHIELD_TEST_TO : process.env.SHIELD_TO;
  if (!channels().email || !to || !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.SHIELD_RESEND_KEY,
      "Idempotency-Key": id,
    },
    body: JSON.stringify({ from: process.env.SHIELD_FROM, to: [to], subject: "SlotGuard Security Shield", text }),
  });
  return response.ok && Boolean(((await response.json()) as { id?: string }).id);
}

export async function deliver(channel: string, now = new Date()) {
  const job = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7282,hashtext(${channel}))`;
    if (await tx.shieldDelivery.findFirst({ where: { channel, lastAt: { gt: new Date(+now - 60000) } } })) return;
    const row = await tx.shieldDelivery.findFirst({
      where: { channel, state: { in: ["queued", "sending"] }, nextAt: { lte: now } },
      orderBy: { nextAt: "asc" },
      include: { incident: true },
    });
    if (!row) return;
    const lock = await tx.shieldDelivery.updateMany({
      where: { id: row.id, state: row.state, attempts: row.attempts },
      data: { state: "sending", lastAt: now, attempts: { increment: 1 }, nextAt: new Date(+now + 120000) },
    });
    if (lock.count) return row;
  });
  if (!job) return;
  const { source, kind, severity } = job.incident;
  const text = `SlotGuard · ${job.phase === "recovered" ? "Восстановлено" : severity} · ${source} · ${kind}. Проверьте раздел «Безопасность» и журнал процесса.`;
  let ok = false;
  try {
    if (channels()[channel as "email" | "max"])
      ok =
        channel === "email"
          ? await sendEmail(text, job.id)
          : Boolean(await maxSendMessage(process.env.SHIELD_MAX_ADMIN_ID!, text));
  } catch {
    /* Do not log addresses, credentials or provider responses. */
  }
  await prisma.shieldDelivery.updateMany({
    where: { id: job.id, attempts: job.attempts + 1 },
    data: {
      state: ok ? "accepted" : job.attempts >= 5 ? "failed" : "queued",
      nextAt: new Date(+now + 60000 * 2 ** job.attempts),
    },
  });
  return ok;
}

export async function cleanup() {
  const before = (days: number) => new Date(Date.now() - days * 86400000);
  await prisma.$executeRaw`DELETE FROM "ShieldEvent" WHERE id IN
    (SELECT id FROM "ShieldEvent" WHERE state IN ('done','failed') AND "createdAt"<${before(7)} LIMIT 1000)`;
  await prisma.$executeRaw`DELETE FROM "ShieldIncident" WHERE id IN
    (SELECT id FROM "ShieldIncident" WHERE "openKey" IS NULL AND COALESCE("recoveredAt","lastAt")<${before(90)} LIMIT 500)`;
}
