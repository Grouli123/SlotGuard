import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import {HttpError} from "./httpError";
import { ShieldEvent } from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";

type Provider = "vk" | "max";
const key = (label: string) =>
  createHmac("sha256", process.env.SHIELD_INBOX_KEY || config.jwtSecret)
    .update("slotguard:inbox:v1:" + label)
    .digest();
function valid(value: unknown) {
  return (typeof value === "string" && value.length > 0) || Number.isSafeInteger(value);
}

// Use provider IDs, including the peer when the message number is local to a conversation.
export function identity(provider: Provider, e: any) {
  const type = provider === "vk" ? e.type : e.update_type;
  let parts: unknown[];
  if (provider === "vk") {
    const m = e.object?.message;
    if (valid(e.event_id)) parts = [e.group_id, e.event_id];
    else if (type === "message_event") parts = [e.group_id, e.object?.event_id];
    else parts = [e.group_id, m?.peer_id, m?.conversation_message_id || m?.id || undefined];
  } else if (type === "message_callback") parts = [e.callback?.callback_id];
  else if (type === "message_created") parts = [e.message?.body?.mid];
  else if (type === "bot_started")
    parts = [e.user?.user_id, e.chat_id, e.timestamp, JSON.stringify(e.payload ?? null)];
  else return null;
  if (!parts.every(valid)) return null;
  return createHmac("sha256", key("id"))
    .update(JSON.stringify([provider, type, ...parts]))
    .digest("hex");
}

export async function enqueue(provider: Provider, event: any) {
  const id = identity(provider, event);
  if (!id) return false;
  const { secret, secret_key, access_token, ...data } = event;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("payload"), nonce);
  cipher.setAAD(Buffer.from(provider + id));
  const body = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  const payload = Buffer.concat([nonce, cipher.getAuthTag(), body]);
  await prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7285,1)`;
    if(await tx.shieldEvent.findUnique({where:{id},select:{id:true}}))return;
    if(await tx.shieldEvent.count({where:{state:{in:["queued","running"]}}})>=2000){
      throw new HttpError(503,"Queue busy");
    }
    await tx.shieldEvent.create({data:{id,provider,payload}});
  });
  return true;
}

function read(row: ShieldEvent) {
  const b = Buffer.from(row.payload!);
  const cipher = createDecipheriv("aes-256-gcm", key("payload"), b.subarray(0, 12));
  cipher.setAAD(Buffer.from(row.provider + row.id));
  cipher.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString());
}

import {allowed} from "../shield/policy";
type Handler = (provider: string, data: any) => Promise<void>;
export async function processOne(handle: Handler) {
  const [row] = await prisma.$queryRaw<ShieldEvent[]>`
    UPDATE "ShieldEvent" SET state='running', attempts=attempts+1, "nextAt"=NOW()+interval '2 minutes'
    WHERE id=(SELECT id FROM "ShieldEvent" WHERE state IN ('queued','running')
      AND ((provider='max' AND ${allowed("max")}) OR (provider='vk' AND ${allowed("vk")})) AND "nextAt"<=NOW() ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  if (!row) return false;
  const where = { id: row.id, attempts: row.attempts, state: "running" };
  const renew = setInterval(() => {
    void prisma.shieldEvent
      .updateMany({ where, data: { nextAt: new Date(Date.now() + 120000) } })
      .catch(() => console.warn("Inbox lease unavailable"));
  }, 30000);
  try {
    await handle(row.provider, read(row));
    await prisma.shieldEvent.updateMany({ where, data: { state: "done", payload: null } });
  } catch {
    await prisma.shieldEvent.updateMany({
      where,
      data: {
        state: row.attempts >= 8 ? "failed" : "queued",
        nextAt: new Date(Date.now() + Math.min(3600, 5 * 2 ** row.attempts) * 1000),
      },
    });
  } finally {
    clearInterval(renew);
  }
  return true;
}

export function startInbox(handle: Handler) {
  async function next() {
    let busy = false;
    try {
      busy = await processOne(handle);
    } catch {
      console.warn("Inbox database unavailable");
    }
    setTimeout(next, busy ? 20 : 2000).unref();
  }
  void next();
}
