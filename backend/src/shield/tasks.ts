import type { ShieldMaxTask } from "@prisma/client";
import { Request, Response } from "express";
import { createHash } from "node:crypto";
import { prisma } from "../db";
import { safeEqual } from "../lib/secureCompare";
import { observe } from "../lib/incidents";
import { actor, digest, maxSettings, sendAdmin } from "./max";
import { formatReport } from "./health";

const active = ["queued", "running", "submitting"];
const pending = { state: { in: active } };
const signals = new Map<string, { n: number; until: number }>();
export function signal(kind: "invalid" | "repeats" | "limited" | "overload") {
  const now = Date.now();
  const bucket = signals.get(kind);
  if (!bucket || bucket.until < now) signals.set(kind, { n: 1, until: now + 60000 });
  else bucket.n++;
}
export async function collectSignals() {
  const issue = [...signals].find(([k, b]) => b.n >= (k === "overload" ? 1 : 5));
  if (issue || signals.size || (await prisma.shieldIncident.findUnique({ where: { openKey: "shield-abuse" } }))) {
    await observe("shield-abuse", issue?.[0] ?? "ok");
    if (issue) signals.delete(issue[0]);
    for (const [k, b] of signals) if (b.until < Date.now()) signals.delete(k);
  }
  const problem = await prisma.shieldMaxTask.findFirst({
    where: {
      OR: [
        { state: { in: ["failed", "uncertain"] }, createdAt: { gt: new Date(Date.now() - 3600000) } },
        { ...pending, nextAt: { lt: new Date(Date.now() - 120000) } },
      ],
    },
    select: { id: true },
  });
  await observe("shield-commands", problem ? "failed" : "ok");
}

export async function manualCheck(run: () => Promise<number>) {
  const count = await prisma.$executeRaw`
    INSERT INTO "ShieldWindow" ("key","until") VALUES ('manual',NOW()+interval '30 seconds')
    ON CONFLICT ("key") DO UPDATE SET "until"=EXCLUDED."until"
    WHERE "ShieldWindow"."until"<=NOW()`;
  if (!count) return null;
  return run();
}

export async function accept(req: Request, res: Response) {
  const cfg = maxSettings();
  if (!cfg) return res.sendStatus(404);
  if (!safeEqual(req.header("X-Max-Bot-Api-Secret"), cfg.secret)) {
    signal("invalid");
    return res.sendStatus(403);
  }
  const e = req.body;
  const start = e?.update_type === "bot_started";
  if (!start && e?.update_type !== "message_created") return res.sendStatus(400);
  const m = e.message;
  const sender = start ? e.user : m?.sender;
  if (
    !Number.isSafeInteger(sender?.user_id) ||
    sender.is_bot === true ||
    !cfg.users.includes(String(sender.user_id))
  ) {
    signal("invalid");
    return res.sendStatus(403);
  }
  if (!start && (m?.recipient?.chat_type !== "dialog" || String(m.recipient.user_id) !== cfg.bot))
    return res.sendStatus(403);
  if (!Number.isSafeInteger(e.timestamp) || Math.abs(Date.now() - e.timestamp) > 86400000)
    return res.sendStatus(400);
  if (
    start
      ? !Number.isSafeInteger(e.chat_id)
      : typeof m.body?.mid !== "string" || !m.body.mid || m.body.mid.length > 256
  )
    return res.sendStatus(400);
  const text = start ? "/start" : m.body.text;
  if (typeof text !== "string" || text.length > 64) return res.sendStatus(400);
  const match = /^\/(start|help|status|security|incidents|check|uptime|backup|server|firewall|waf|integrity|database|bots|localization|updates)(?: ([1-9]|1\d|20))?$/.exec(
    text.trim(),
  );
  if (!match || (match[2] && match[1] !== "incidents")) return res.json({ ok: true });
  const who = actor(String(sender.user_id));
  const id = digest(
    JSON.stringify([cfg.bot, e.update_type, ...(start ? [sender.user_id, e.chat_id, e.timestamp] : [m.body.mid])]),
  );
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7283,1)`;
    if (await tx.shieldMaxTask.findUnique({ where: { id }, select: { id: true } })) return "repeats";
    if (
      (await tx.shieldMaxTask.count({ where: { actor: who, createdAt: { gt: new Date(Date.now() - 60000) } } })) >=
      12
    )
      return "limited";
    if ((await tx.shieldMaxTask.count({ where: pending })) >= 250) return "overload";
    await tx.shieldMaxTask.create({ data: { id, actor: who, command: match[1], page: Number(match[2] || 1) } });
    return "accepted";
  });
  if (result !== "accepted") signal(result);
  if (result === "overload") return res.sendStatus(503);
  // Acknowledge throttled commands without executing or asking MAX to redeliver.
  return res.json({ ok: true });
}

function localMinute(now: Date) {
  const stamp = new Date(+now + 3 * 3600000).toISOString();
  return { day: stamp.slice(0, 10), time: stamp.slice(11, 16) };
}
export async function scheduleDaily(now = new Date()) {
  const cfg = maxSettings();
  if (!cfg?.daily) return false;
  const { day, time } = localMinute(now);
  if (time < cfg.daily) return false;
  const id = createHash("sha256")
    .update("slotguard:daily:" + day)
    .digest("hex");
  const result = await prisma.shieldMaxTask.createMany({
    data: [{ id, actor: actor(cfg.owner), command: "daily", createdAt: now, nextAt: now }],
    skipDuplicates: true,
  });
  return result.count === 1;
}

export async function processTask(check: () => Promise<number>, now = new Date()) {
  const cfg = maxSettings();
  if (!cfg) return false;
  const [job] = await prisma.$queryRaw<ShieldMaxTask[]>`
    UPDATE "ShieldMaxTask" SET state='running',attempts=attempts+1,"nextAt"=${new Date(+now + 120000)}
    WHERE id=(SELECT id FROM "ShieldMaxTask" WHERE state IN ('queued','running') AND "nextAt"<=${now}
    ORDER BY "nextAt" LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
  if (!job) return false;
  const where = { id: job.id, attempts: job.attempts };
  const finish = async (state: string) =>
    prisma.shieldMaxTask.updateMany({
      where,
      data: {
        state,
        sentAt: state === "accepted" ? new Date() : undefined,
        nextAt: new Date(+now + Math.min(900000, 5000 * 2 ** job.attempts)),
      },
    });
  const recipient = cfg.users.find((u) => actor(u) === job.actor);
  const daily = job.command === "daily";
  if (
    !recipient ||
    (daily && (!cfg.daily || recipient !== cfg.owner || localMinute(job.createdAt).day !== localMinute(now).day))
  ) {
    await finish("superseded");
    return true;
  }
  let submitting = false;
  try {
    let reply: string;
    if (job.command === "check") {
      const lease = await prisma.shieldMaxTask.updateMany({
        where: { ...where, started: false },
        data: { started: true },
      });
      const checked = lease.count ? await manualCheck(check) : null;
      reply =
        (checked
          ? "Проверено компонентов · " + checked
          : "Использую последние результаты. Действует ограничение частоты.") +
        "\n" +
        (await formatReport("status"));
    } else reply = await formatReport(job.command, job.page, now);
    const ok = await sendAdmin(
      reply,
      recipient,
      daily
        ? async () => {
            const lock = await prisma.shieldMaxTask.updateMany({
              where: { ...where, state: "running" },
              data: { state: "submitting" },
            });
            submitting = !!lock.count;
            return submitting;
          }
        : undefined,
      job.command==="start"||job.command==="help",
    );
    await finish(ok ? "accepted" : submitting ? "uncertain" : job.attempts >= 6 ? "failed" : "queued");
  } catch (err) {
    // MAX has no documented idempotency key. A daily request with an ambiguous
    // outcome is never blindly re-sent, even after a worker crash.
    const ambiguous = submitting && !(typeof err === "number" && [400, 401, 403, 429].includes(err));
    await finish(ambiguous ? "uncertain" : job.attempts >= 6 ? "failed" : "queued");
  }
  return true;
}

export function startTasks(check: () => Promise<number>) {
  if (!maxSettings()) return;
  async function loop() {
    let busy = false;
    try {
      busy = await processTask(check);
    } catch {
      console.warn("Shield administrative queue unavailable");
    }
    setTimeout(loop, busy ? 250 : 1500).unref();
  }
  void loop();
}
export async function maintainTasks() {
  await prisma.shieldMaxTask.updateMany({
    where: { state: "submitting", nextAt: { lt: new Date() } },
    data: { state: "uncertain" },
  });
  await collectSignals();
  await scheduleDaily();
}
