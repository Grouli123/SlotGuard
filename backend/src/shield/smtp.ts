import { allowed } from "./policy";
import { createHash } from "node:crypto";
import { prisma } from "../db";
import {resolvePublic} from "./network";
import mail from "nodemailer";
const address = (s = "") =>
  s.length <= 254 && /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(s);
export function smtpSettings(test = false) {
  const e = process.env,
    host = e.SHIELD_SMTP_HOST || "",
    port = Number(e.SHIELD_SMTP_PORT || 465);
  const from = e.SHIELD_SMTP_FROM,
    to = test ? e.SHIELD_SMTP_TEST_TO : e.SHIELD_SMTP_TO;
  const user = e.SHIELD_SMTP_USER,
    pass = e.SHIELD_SMTP_PASSWORD;
  const timeout = Number(e.SHIELD_SMTP_TIMEOUT_MS || 8000);
  if (
    e.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    !allowed("smtp") ||
    e.SHIELD_SMTP_ENABLED !== "true" ||
    e.SHIELD_SMTP_SECURE !== "true" ||
    host !== e.SHIELD_SMTP_APPROVED_HOST ||
    (host !== "localhost" && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isInteger(timeout) ||
    timeout < 1000 ||
    timeout > 15000 ||
    !user ||
    !pass ||
    !from ||
    !to ||
    !address(from) ||
    !address(to) ||
    [from,to].some(a=>/@(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud)\.com$/i.test(a)) ||
    ![from, to].every((a) => e.SHIELD_SMTP_APPROVED_DOMAINS?.split(",").includes(a.split("@")[1]))
  )
    return null;
  return { host, port, from, to, user, pass, timeout };
}
export async function sendEmail(text: string, id: string, test = false) {
  const cfg = smtpSettings(test);
  if (!cfg) return false;
  const { host, port, from, to, user, pass, timeout } = cfg;
  const address = host==="localhost" && process.env.NODE_ENV!=="production"?"127.0.0.1":
    (await resolvePublic(host).catch(()=>[]))[0]?.address;
  if(!address)return false;
  const client = mail.createTransport({
    host:address,
    port,
    secure: true,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2", servername: host },
    auth: { user, pass },
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    dnsTimeout: timeout,
    disableUrlAccess: true,
    disableFileAccess: true,
    logger: false,
    debug: false,
  });
  try {
    const result = await client.sendMail({
      from,
      to,
      subject: "SlotGuard Security Shield",
      messageId: "<" + createHash("sha256").update(id).digest("hex") + "@" + from.split("@")[1] + ">",
      text: test ? "SlotGuard SMTP test" : text,
    });
    return result.accepted?.length === 1;
  } catch {
    return false;
  } finally {
    client.close();
  }
}
export async function testMail(adminId:number) {
  if (!smtpSettings(true)) return 409;
  const changed = await prisma.$executeRaw`INSERT INTO "ShieldWindow" ("key","until","count")
 VALUES ('smtp-test', NOW()+interval '5 minutes',1) ON CONFLICT ("key") DO UPDATE SET "until"=EXCLUDED."until"
 WHERE "ShieldWindow"."until"<=NOW()`;
  if (!changed) return 429;
  await prisma.auditLog.create({data:{entityType:"shield",entityId:0,action:"smtp-test",actor:"admin:"+adminId}});
  const ok = await sendEmail("", crypto.randomUUID(), true);
  const checkedAt = new Date(),
    data = { checkedAt, state: ok ? "ok" : "failed", successAt: ok ? checkedAt : undefined };
  await prisma.shieldReading.upsert({
    where: { source: "smtp-test" },
    create: { source: "smtp-test", ...data },
    update: data,
  });
  return ok ? 200 : 502;
}
