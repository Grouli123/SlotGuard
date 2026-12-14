import {transport,allowed} from "../shield/policy";
import {checkHost} from "../shield/host";
import {deniedCount} from "../shield/policy";
import { inspectAdmin, maxSettings } from "../shield/max";
import { databaseCheck, backup, webCheck, heartbeat } from "../shield/health";
import { startTasks, maintainTasks } from "../shield/tasks";
import { observe, deliver, cleanup, channels } from "./incidents";
import { checkProvider } from "./providerChecks";
import { prisma } from "../db";
import { config } from "../config";

type Role = "admin" | "client";
const states = ["ok", "unauthorized", "forbidden", "conflict", "limited", "network", "error"] as const;
type State = (typeof states)[number];
type Health = State | "identity" | "webhook" | "unverified" | "unknown" | "stale";
type RecordState = { state: Health; at: number };

const polls = new Map<Role, RecordState>();

export function classify(code: number): State {
  switch (code) {
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 409:
      return "conflict";
    case 429:
      return "limited";
    case 0:
      return "network";
    default:
      return "error";
  }
}

export function recordPoll(role: Role, state: State) {
  if (!states.includes(state)) return false;
  if (monitoring && state !== "conflict" && polls.get(role)?.state !== state) {
    void observe(role + "-poll", state).catch(() => console.warn("Polling history unavailable"));
  }
  polls.set(role, { state, at: Date.now() });
  return true;
}

export function snapshot(now = Date.now()) {
  function read(item?: RecordState) {
    if (!item) return { state: "unknown", at: null };
    return { state: now - item.at > 100_000 ? "stale" : item.state, at: item.at };
  }
  return (["admin", "client"] as const).map((role) => ({
    role,
    polling: read(polls.get(role)),
  }));
}

export async function inspect(token: string, expected?: string): Promise<Health> {
  try {
    const call = async (method: string) => {
      const res = await transport("telegram")("https://api.telegram.org/bot" + token + "/" + method, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw res.status;
      const data = (await res.json()) as {
        ok?: boolean;
        result?: { id?: number; is_bot?: boolean; url?: string };
      };
      if (data?.ok !== true) throw 500;
      return data.result;
    };
    const me = await call("getMe");
    if (!Number.isSafeInteger(me?.id) || me?.is_bot !== true) return "error";
    if (expected && String(me.id) !== expected) return "identity";
    const hook = await call("getWebhookInfo");
    if (typeof hook?.url !== "string") return "error";
    if (hook.url) return "webhook";
    return expected ? "ok" : "unverified";
  } catch (e) {
    return classify(typeof e === "number" ? e : 0);
  }
}

const next = new Map<string, number>();
const delays = new Map<string, number>();
const active = new Set<string>();
const started = Date.now();

export async function checkAll(manual = false, onlyAdmin = false) {
  const sources: [string, () => Promise<string>][] = [];
  if (config.adminBotToken)
    sources.push(["admin", () => inspect(config.adminBotToken!, process.env.SHIELD_ADMIN_ID)]);
  if (config.clientBotToken)
    sources.push(["client", () => inspect(config.clientBotToken!, process.env.SHIELD_CLIENT_ID)]);
  if (config.max.botToken) sources.push(["max", () => checkProvider("max")]);
  if (config.vk.groupToken) sources.push(["vk", () => checkProvider("vk")]);
  sources.push(["api", () => webCheck(false)]);
  if (allowed("site") && process.env.SHIELD_SITE_URL) sources.push(["site", () => webCheck(true)]);
  if (process.env.SHIELD_BACKUP_STATUS_FILE) sources.push(["backup", async () => (await backup()).state]);
  if (maxSettings())
    sources.push([
      "max-admin",
      async () => {
        const result = await inspectAdmin();
        if (result.api === "ok") await observe("max-hook", result.webhook);
        return result.api;
      },
    ]);
  let runs = 0;
  await Promise.all(
    sources
      .filter(([name]) => !onlyAdmin || name === "max-admin")
      .map(async ([name, probe]) => {
        const delay = delays.get(name) || 0;
        const base = ["vk", "max", "max-admin", "site", "backup"].includes(name) ? 60000 : 30000;
        const advance = manual && delay === base ? base - 15000 : 0;
        if (active.has(name) || Date.now() < (next.get(name) || 0) - advance) return;
        active.add(name);
        runs++;
        try {
          const state = await probe();
          const base = ["vk", "max", "max-admin", "site", "backup"].includes(name) ? 60000 : 30000;
          const delay = ["network", "error", "limited", "unauthorized", "forbidden"].includes(state)
            ? Math.min((delays.get(name) || base) * 2, 300000)
            : base;
          delays.set(name, delay);
          next.set(name, Date.now() + delay);
          await observe(name, state);
        } finally {
          active.delete(name);
        }
      }),
  );
  return runs;
}

let monitoring = false;
export function startGuard() {
  if (monitoring) return;
  monitoring = true;
  function every(ms: number, fn: () => Promise<unknown>) {
    async function run() {
      try {
        await fn();
      } catch {
        console.warn("Shield job unavailable");
      }
      setTimeout(run, ms).unref();
    }
    void run();
  }
  every(5000, checkAll);
  every(30000, databaseCheck);
  startTasks(() => checkAll(true));
  every(30000, maintainTasks);
  every(60000, async () => {
    const failed = await prisma.shieldDelivery.findFirst({
      where: { state: { in: ["overflow", "failed"] }, nextAt: { gt: new Date(Date.now() - 3600000) } },
      select: { id: true },
    });
    await observe("shield-delivery", failed ? "failed" : "ok");
  });
  const conflicts = new Map<string, number>();
  every(30000, async () => {
    for (const row of snapshot()) {
      if (row.polling.state === "conflict") {
        const since = conflicts.get(row.role) ?? Date.now();
        conflicts.set(row.role, since);
        if (Date.now() - since < 30000) continue;
      } else conflicts.delete(row.role);
      if (!(row.role === "admin" ? config.adminBotToken : config.clientBotToken)) continue;
      if (row.polling.at && row.polling.state !== "stale") {
        await observe(row.role + "-poll", row.polling.state, new Date(row.polling.at));
      } else if (Date.now() - started > 100000) await observe(row.role + "-poll", row.polling.state);
    }
    const failed = await prisma.shieldEvent.findFirst({
      where: {
        OR: [
          { state: "failed" },
          { state: { in: ["queued", "running"] }, nextAt: { lt: new Date(Date.now() - 120000) } },
        ],
      },
      select: { id: true },
    });
    await observe("inbox", failed ? "failed" : "ok");
    await heartbeat();
  });
  for (const channel of ["email", "max"])
    every(15000, async () => {
      if (channels()[channel as "email" | "max"]) await deliver(channel);
    });
  let previous=0;
  every(60000,async()=>{
    await checkHost();
    const count=deniedCount();
    if(count!==previous||await prisma.shieldIncident.findUnique({where:{openKey:"egress"}}))await observe("egress",count!==previous?"warning":"ok");
    previous=count;
    const login=await prisma.shieldIncident.findUnique({where:{openKey:"access"}});
    if(login&&Date.now()-login.lastAt.getTime()>900000)await observe("access","ok");
  });
  every(3600000, cleanup);
}

export async function sendPoll(state: State) {
  const key = config.channelApiKeysByName.get("telegram");
  if (!key) return;
  try {
    const response = await transport("internal")(config.internalApiBaseUrl + "/bot-heartbeat", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
      headers: { "X-Api-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ state }),
    });
    if (!response.ok) console.warn("BotGuard heartbeat rejected", response.status);
  } catch {
    console.warn("BotGuard heartbeat unavailable");
  }
}
