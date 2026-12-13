import { alert } from "./shieldAlert";
import { config } from "../config";

type Role = "admin" | "client";
const states = ["ok", "unauthorized", "forbidden", "conflict", "limited", "network", "error"] as const;
type State = typeof states[number];
type Health = State | "identity" | "webhook" | "unverified" | "unknown" | "stale";
type RecordState = { state: Health; at: number };
const probes = new Map<Role, RecordState>();
const polls = new Map<Role, RecordState>();

export function classify(code: number): State {
  switch (code) {
    case 401: return "unauthorized";
    case 403: return "forbidden";
    case 409: return "conflict";
    case 429: return "limited";
    case 0: return "network";
    default: return "error";
  }
}

export function recordPoll(role: Role, state: State) {
  if (!states.includes(state)) return false;
  polls.set(role, {state, at: Date.now()});
  return true;
}

export function snapshot(now = Date.now()) {
  function read(item?: RecordState) {
    if (!item) return {state: "unknown", at: null};
    return {state: now - item.at > 100_000 ? "stale" : item.state, at: item.at};
  }
  return (["admin","client"] as const).map(role => ({
    role, api: read(probes.get(role)), polling: read(polls.get(role))
  }));
}

export async function inspect(token: string, expected?: string): Promise<Health> {
  try {
    const call = async (method: string) => {
      const res = await fetch("https://api.telegram.org/bot" + token + "/" + method,
        {method:"POST", redirect:"error", signal: AbortSignal.timeout(8000)});
      if (!res.ok) throw res.status;
      const data = await res.json() as {ok?: boolean; result?: {id?: number; is_bot?: boolean; url?: string}};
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

export function startGuard() {
  setInterval(() => {
    for (const row of snapshot()) {
      if (row.polling.at) void alert(row.role + "-poll", row.polling.state);
    }
  }, 30000).unref();
  function watch(role: Role, token?: string, expected?: string) {
    if (!token) return;
    let delay = 30000;
    async function tick(secret: string) {
      const state = await inspect(secret, expected);
      if (probes.get(role)?.state !== state) console.info("BotGuard", role, state);
      probes.set(role, {state, at: Date.now()});
      void alert(role + "-api",state);
      delay = ["network","limited","error","unauthorized","forbidden"].includes(state)
        ? Math.min(300000, delay * 2) : 30000;
      setTimeout(() => void tick(secret), delay).unref();
    }
    void tick(token);
  }
  watch("admin", config.adminBotToken, process.env.SHIELD_ADMIN_ID);
  watch("client", config.clientBotToken, process.env.SHIELD_CLIENT_ID);
}

export async function sendPoll(state: State) {
  const key = config.channelApiKeysByName.get("telegram");
  if (!key) return;
  try {
    const response = await fetch(config.internalApiBaseUrl + "/bot-heartbeat", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: {"X-Api-Key":key,"Content-Type":"application/json"},
      body: JSON.stringify({state})
    });
    if (!response.ok) console.warn("BotGuard heartbeat rejected", response.status);
  } catch { console.warn("BotGuard heartbeat unavailable"); }
}
