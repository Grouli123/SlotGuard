import {transport,allowed} from "../shield/policy";
import { createHmac } from "node:crypto";
import { config } from "../config";
import { safeEqual } from "../lib/secureCompare";

const BASE = "https://platform-api2.max.ru";

const id = (s: string) => /^[1-9]\d{0,15}$/.test(s) && Number.isSafeInteger(Number(s));
export function maxSettings() {
  const env = process.env;
  const token = env.SHIELD_MAX_ADMIN_TOKEN?.trim();
  if (!allowed("max-admin") || env.SHIELD_MAX_ADMIN_ENABLED !== "true" || !token) return null;
  const secret = env.SHIELD_MAX_ADMIN_WEBHOOK_SECRET || "";
  const bot = env.SHIELD_MAX_ADMIN_BOT_ID || "";
  const owner = env.SHIELD_MAX_ADMIN_USER_ID || "";
  const users = [
    ...new Set([
      owner,
      ...(env.SHIELD_MAX_ADMIN_ALLOWLIST || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ]),
  ];
  const url = env.SHIELD_MAX_ADMIN_WEBHOOK_URL || "";
  if (
    !id(bot) ||
    users.length > 20 ||
    users.includes(bot) ||
    !users.every(id) ||
    token === (process.env.MAX_BOT_TOKEN?.trim() || config.max.botToken?.trim()) ||
    bot === env.SHIELD_MAX_ID ||
    !/^[-_a-zA-Z0-9]{32,256}$/.test(secret) ||
    safeEqual(secret, config.max.webhookSecret) ||
    !/^[a-f0-9]{64}$/i.test(env.SHIELD_INBOX_KEY || "") ||
    env.SHIELD_INBOX_KEY === config.jwtSecret ||
    !/^https:\/\/[a-zA-Z0-9.-]+\/webhook\/shield-max$/.test(url) ||
    url === env.SHIELD_MAX_WEBHOOK
  )
    return null;
  const time = env.SHIELD_MAX_DAILY_TIME || "09:00";
  const daily = env.SHIELD_MAX_DAILY_ENABLED === "true" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : null;
  return { token, secret, bot, owner, users, url, daily };
}
export function configuration() {
  if (!process.env.SHIELD_MAX_ADMIN_TOKEN?.trim()) return "unconfigured";
  if (process.env.SHIELD_MAX_ADMIN_ENABLED !== "true") return "disabled";
  return maxSettings() ? "configured" : "invalid";
}
export function digest(value: string) {
  return createHmac("sha256", process.env.SHIELD_INBOX_KEY!)
    .update("shield-max:v1:" + value)
    .digest("hex");
}
export function actor(user: string) {
  return digest("actor:" + user);
}

type Settings = NonNullable<ReturnType<typeof maxSettings>>;
async function request(cfg: Pick<Settings, "token">, path: string, body?: object) {
  const res = await transport("max-admin")(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: cfg.token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw res.status;
  return (await res.json()) as any;
}
export async function readBotId() {
  const token = process.env.SHIELD_MAX_ADMIN_TOKEN?.trim();
  if (!token || token === (process.env.MAX_BOT_TOKEN?.trim() || config.max.botToken?.trim())) throw Error();
  const me = await request({ token }, "/me");
  if (me?.is_bot !== true || !id(String(me.user_id)) || String(me.user_id) === process.env.SHIELD_MAX_ID)
    throw Error();
  return String(me.user_id);
}
function failure(err: unknown) {
  return err === 401
    ? "unauthorized"
    : err === 403
      ? "forbidden"
      : err === 429
        ? "limited"
        : typeof err === "number"
          ? "error"
          : "network";
}
let verified: { fingerprint: string; until: number } | undefined;
async function verify(cfg: Settings, force = false) {
  const fingerprint = digest("token:" + cfg.bot + ":" + cfg.token);
  if (!force && verified?.fingerprint === fingerprint && verified.until > Date.now()) return true;
  verified = undefined;
  const me = await request(cfg, "/me");
  if (me?.is_bot !== true || String(me.user_id) !== cfg.bot) return false;
  verified = { fingerprint, until: Date.now() + 60000 };
  return true;
}
export async function inspectAdmin() {
  const cfg = maxSettings();
  if (!cfg) return { api: "unconfigured", webhook: "unconfigured" };
  let api = "unknown";
  try {
    if (!(await verify(cfg, true))) return { api: "identity", webhook: "unknown" };
    api = "ok";
    const result = await request(cfg, "/subscriptions");
    const list = result?.subscriptions;
    const sub = Array.isArray(list) && list.length === 1 ? list[0] : null;
    const types = sub?.update_types;
    const matches =
      sub?.url === cfg.url &&
      (types == null ||
        (Array.isArray(types) &&
          (!types.length || ["message_created", "bot_started"].every((t) => types.includes(t)))));
    return { api, webhook: matches ? "ok" : "webhook" };
  } catch (err) {
    return api === "ok" ? { api, webhook: failure(err) } : { api: failure(err), webhook: "unknown" };
  }
}

// Explicit CLI only. Never change an existing subscription or run on server startup.
export async function subscribe() {
  const cfg = maxSettings();
  if (!cfg) return false;
  const me = await request(cfg, "/me");
  if (!me?.is_bot || String(me.user_id) !== cfg.bot) return false;
  const { subscriptions } = await request(cfg, "/subscriptions");
  if (!Array.isArray(subscriptions) || subscriptions.length !== 0) return false;
  return (
    (
      await request(cfg, "/subscriptions", {
        url: cfg.url,
        secret: cfg.secret,
        update_types: ["message_created", "bot_started"],
      })
    )?.success === true
  );
}

export async function sendAdmin(text: string, recipient?: string, beforePost?: () => Promise<boolean>,menu=false) {
  const cfg = maxSettings();
  if (!cfg) return false;
  const to = recipient ?? cfg.owner;
  if (!cfg.users.includes(to) || !(await verify(cfg))) return false;
  if (beforePost && !(await beforePost())) return false;
  const result = await request(cfg, "/messages?user_id=" + to, { text: text.slice(0, 3900),
    ...(menu?{attachments:[{type:"inline_keyboard",payload:{buttons:[
      ["status","security","incidents"],["server","database","backup"],["firewall","waf","integrity"],["bots","localization","updates"],["check","uptime","help"]
    ].map(row=>row.map(name=>({type:"message",text:"/"+name})))}}]}:{}) });
  return Boolean(result?.message?.body?.mid);
}
