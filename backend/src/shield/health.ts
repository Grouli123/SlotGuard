import { rows as menu } from "./menu";
import {transport,allowed} from "../shield/policy";
import {hostReport,components} from "./host";
import {policyReport} from "./policy";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { config } from "../config";
import { prisma } from "../db";
import { moscow, titles, describe, alertText } from "./format";
import { configuration, maxSettings, sendAdmin } from "./max";
import { observe, sendEmail } from "../lib/incidents";
import { randomUUID } from "node:crypto";

type Backup = { state: string; backup?: Date; restore?: Date; lastSuccess?: Date; result?: string };
export async function backup(now = new Date()): Promise<Backup> {
  const file = process.env.SHIELD_BACKUP_STATUS_FILE;
  if (!file) return { state: "unconfigured" };
  try {
    const handle = await open(file, constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let input;
    try {
      const meta = await handle.stat();
      if (!meta.isFile() || meta.size > 4096 || meta.nlink!==1 || (process.env.NODE_ENV==="production" && (meta.uid!==0 || (meta.mode & 0o027)!==0))) return { state: "missing" };
      const buf=Buffer.alloc(4097);
      const n=(await handle.read(buf,0,buf.length,0)).bytesRead;
      if(n!==meta.size)throw Error();
      input=JSON.parse(buf.subarray(0,n).toString());
    } finally {
      await handle.close();
    }
    const date = (v: unknown) =>
      typeof v === "string" &&
      /^\d{4}-.*(Z|[+-]\d\d:\d\d)$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      Date.parse(v) <= +now
        ? new Date(v)
        : undefined;
    const b = date(input.backupAt),
      r = date(input.restoreAt);
    const result = input.restoreOK === true && r ? "успешно" : input.restoreOK === false ? "ошибка" : "не проверено";
    const state = input.backupFailed===true?"failed":
      input.restoreOK === false
        ? "restore"
        : !b ? "missing"
          : +now - +b > 26 * 3600000 ? "stale"
          : !r || input.restoreOK !== true ? "unverified"
          : +now - +r > 31 * 86400000 ? "stale" : "ok";
    return { state, backup: b, restore: r, lastSuccess: input.restoreOK===true?r:date(input.lastRestoreOKAt), result };
  } catch {
    return { state: "missing" };
  }
}
export function backupText(b: Backup, now = new Date()) {
  return [
    "Резервное копирование · " + label(b.state),
    "Копия · " + moscow(b.backup) + " МСК",
    "Возраст · " + (b.backup ? Math.floor((+now - +b.backup) / 60000) + " мин" : "неизвестен"),
    "Восстановление · " + (b.result ?? "не проверено") + " · " + moscow(b.restore),
  ].join("\n");
}
export function label(state: string) {
  return state === "ok"
    ? "работает"
    : state === "stale"
      ? "проверка устарела"
      : state === "unconfigured"
        ? "не настроен"
        : ["unknown", "unverified"].includes(state)
          ? "не проверен"
          : "проблема · " + describe(state);
}
export function enabled() {
  return {
    site: allowed("site") && !!process.env.SHIELD_SITE_URL,
    api: true,
    postgres: true,
    admin: !!config.adminBotToken,
    "admin-poll": !!config.adminBotToken,
    client: !!config.clientBotToken,
    "client-poll": !!config.clientBotToken,
    max: !!config.max.botToken,
    vk: !!config.vk.groupToken,
    "max-admin": !!maxSettings(),
    "max-hook": !!maxSettings(),
    shield: true,
    inbox: true,
    backup: !!process.env.SHIELD_BACKUP_STATUS_FILE,
  };
}
export async function readings(now = new Date()) {
  const records = await prisma.shieldReading.findMany();
  return Object.entries(enabled()).map(([source, on]) => {
    const row = records.find((r) => r.source === source);
    const state = !on ? "unconfigured" : !row ? "unknown" : +now - +row.checkedAt > 100000 ? "stale" : row.state;
    return { source, state, checkedAt: on ? row?.checkedAt : null, successAt: on ? row?.successAt : null };
  });
}
export async function adminCard() {
  const cfg = maxSettings();
  const [last, queued, failed, pending, unresolved, daily] = await Promise.all([
    prisma.shieldDelivery.findFirst({
      where: { channel: "max", acceptedAt: { not: null } },
      orderBy: { acceptedAt: "desc" },
      select: { acceptedAt: true },
    }),
    prisma.shieldDelivery.count({ where: { channel: "max", state: { in: ["queued", "sending"] } } }),
    prisma.shieldDelivery.count({ where: { channel: "max", state: { in: ["failed", "overflow"] } } }),
    prisma.shieldMaxTask.count({ where: { state: { in: ["queued", "running", "submitting"] } } }),
    prisma.shieldMaxTask.count({ where: { state: { in: ["failed", "uncertain"] } } }),
    prisma.shieldMaxTask.findFirst({
      where: { command: "daily" },
      orderBy: { createdAt: "desc" },
      select: { state: true, sentAt: true },
    }),
  ]);
  return {
    configuration: configuration(),
    lastSent: last?.acceptedAt,
    queued,
    failed,
    pending,
    unresolved,
    dailyTime: cfg?.daily ?? null,
    daily,
  };
}
export async function webCheck(site: boolean) {
  try {
    const url = new URL(site ? process.env.SHIELD_SITE_URL! : "http://127.0.0.1:" + config.port + "/health");
    if (site && (url.protocol !== "https:" || url.username || url.password || url.search || url.hash))
      return "unverified";
    const res = await transport(site?"site":"internal")(url, {
      method: site ? "HEAD" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return "error";
    if (!site && ((await res.json()) as { status?: string }).status !== "ok") return "error";
    return "ok";
  } catch {
    return "network";
  }
}

// The database cannot hold its own outage while offline. Retain the first failed
// sample for reconciliation and attempt both independent channels on the second failure.
let outage: Date | undefined;
let failures = 0;
let lastAttempt = 0;
let outageId = "";
const accepted = new Set<string>();
export async function databaseCheck(probe: () => Promise<unknown> = () => prisma.$queryRaw`SELECT 1`) {
  try {
    await probe();
    if (outage && failures >= 2)
      await observe("postgres", "network", outage, { id: outageId, accepted: [...accepted] });
    await observe("postgres", "ok");
    outage = undefined;
    failures = 0;
    lastAttempt = 0;
    accepted.clear();
  } catch {
    if (!outage) {
      outage = new Date();
      outageId = randomUUID();
    }
    if (++failures >= 2 && Date.now() - lastAttempt > 900000) {
      lastAttempt = Date.now();
      const text = alertText(
        {
          id: outageId,
          source: "postgres",
          kind: "network",
          severity: "critical",
          firstAt: outage,
          recoveredAt: null,
        },
        false,
      );
      await Promise.all(
        (
          [
            ["max", () => sendAdmin(text)],
            ["email", () => sendEmail(text, outageId)],
          ] as const
        ).map(async (pair) => {
          const [channel, send] = pair;
          if (!accepted.has(channel) && (await send().catch(() => false))) accepted.add(channel);
        }),
      );
    }
  }
}

export async function heartbeat(now = new Date()) {
  const last = await prisma.shieldReading.findUnique({ where: { source: "shield" } });
  if (last?.state === "ok" && +now - +last.checkedAt > 180000) {
    await observe("shield", "stale", new Date(+last.checkedAt + 180000));
  }
  await observe("shield", "ok", now);
}

export async function formatReport(command: string, page = 1, now = new Date()) {
  const since = new Date(+now - 86400000);
  if (command === "help" || command === "start")
    return ["Ла Ви | Безопасность", ...menu.flat().map(([cmd,title]) =>
      "/" + cmd + (cmd === "incidents" ? " [1–20]" : "") + " — " + title),
      "Техническая справка · Сводка охватывает подключённые проверки приложения. Без отчёта VPS состояние сервера неизвестно."
    ].join("\n");
  if (command === "backup") return backupText(await backup(now), now);
  if (command === "incidents") {
    const rows = await prisma.shieldIncident.findMany({
      take: 5,
      skip: 5 * (page - 1),
      orderBy: [{ firstAt: "desc" }, { id: "desc" }],
    });
    const states: Record<string, string> = {
      open: "открыт",
      acknowledged: "прочитан",
      changed: "изменился",
      recovered: "восстановлен",
    };
    return [
      "Инциденты · стр. " + page + " · МСК",
      ...rows.map((i) =>
        [
          i.id,
          titles[i.source] ?? "Компонент",
          i.severity === "critical" ? "критично" : "предупреждение",
          moscow(i.firstAt),
          states[i.status] ?? "неизвестно",
          describe(i.kind),
        ].join(" · "),
      ),
      rows.length === 5 && page < 20 ? "/incidents " + (page + 1) : rows.length ? "Конец списка" : "Нет записей",
    ].join("\n");
  }
  const rows = (await readings(now)).filter(r => r.state !== "unconfigured");
  if(command==="localization"){
    const p=policyReport();
    return [p.mode,...p.services.map(x=>x.name+" · "+(!x.allowed?"отключено":x.approved?"допуск владельца":"требуется подтверждение")),"Отказов · "+p.blocked].join("\n");
  }
  if (command==="database" || command==="bots") {
    const list=rows.filter(r=>command==="database" ? r.source==="postgres" :
      ["vk","max","max-admin","max-hook","admin","client"].includes(r.source));
    return list.map(r=>titles[r.source]+" · "+label(r.state)+" · "+moscow(r.checkedAt)).join("\n")
      || "Нет подключённых проверок";
  }
  if(["server","firewall","waf","integrity","updates"].includes(command)){
    const host=await hostReport();
    if(host.state!=="ok")return "Проверка VPS · "+label(host.state);
    const list=components.filter(k=>command==="server"||command===k);
    const m=host.metrics;
    return ["VPS · "+moscow(new Date(host.at))+" МСК",...list.map(k=>titles[k]+" · "+label(host.checks[k]||"unknown")),
      ...(command==="server"?["CPU "+(m.cpu??"—")+"%, RAM "+m.ram+"%, диск "+m.disk+"%, соединений "+m.connections]:[])].join("\n");
  }
  if (command === "uptime") {
    const [db] = await prisma.$queryRaw<{ boot: Date }[]>`SELECT pg_postmaster_start_time() AS boot`;
    return [
      "Время работы · МСК",
      "Процесс backend · " + Math.floor(process.uptime()) + " с",
      "PostgreSQL с " + moscow(db.boot),
      "Последние успешные проверки",
      ...rows.map((r) => titles[r.source] + " · " + moscow(r.successAt)),
    ].join("\n");
  }
  const open = await prisma.shieldIncident.findMany({
    where: { openKey: { not: null } },
    select: { kind: true, source: true, severity: true },
  });
  const last = rows.filter((r) => r.checkedAt).sort((a, b) => +b.checkedAt! - +a.checkedAt!)[0];
  const summary = [
    "Ла Ви · SlotGuard · МСК",
    ...rows.filter(r=>command!=="daily" || r.source!=="backup").map((r) => titles[r.source] + " — " + label(r.state)),
    "Активные инциденты · " + open.length,
    "Последняя проверка · " + moscow(last?.checkedAt),
  ];
  if (command === "security") {
    const critical = open.filter((i) => i.severity === "critical").length;
    summary.push(
      "Критические · " + critical + " / Предупреждения · " + (open.length - critical),
      "Ошибки авторизации · " + open.filter((i) => ["unauthorized", "forbidden"].includes(i.kind)).length,
      "Инциденты webhook · " + open.filter((i) => i.kind === "webhook").length,
      "Без актуальной проверки · " +
        rows.filter((r) => ["stale", "unknown", "unconfigured", "unverified"].includes(r.state)).length,
    );
  }
  if (command === "daily") {
    const [created, closed] = await Promise.all([
      prisma.shieldIncident.count({ where: { firstAt: { gte: since, lte: now } } }),
      prisma.shieldIncident.count({ where: { recoveredAt: { gte: since, lte: now } } }),
    ]);
    summary.push(
      "За 24 ч · новых " + created + ", восстановлено " + closed,
      "Последний успех · " +
        moscow(rows.filter((r) => r.successAt).sort((a, b) => +b.successAt! - +a.successAt!)[0]?.successAt),
      ...(process.env.SHIELD_BACKUP_STATUS_FILE ? [backupText(await backup(now), now)] : []),
    );
    if (open.length)
      summary.push(...open.slice(0, 8).map((i) => (titles[i.source] ?? "Компонент") + " · " + describe(i.kind)));

  }
  return summary.join("\n");
}
