import {transport,allowed,strict} from "../shield/policy";
import { config } from "../config";

// Передача разрешается только политикой интеграций.
// (раньше использовался Cloudflare Turnstile). Документация: yandex.cloud/ru/docs/smartcaptcha
const VALIDATE_URL = "https://smartcaptcha.yandexcloud.net/validate";

import {createHmac} from "node:crypto";
import {prisma} from "../db";
interface SmartCaptchaResponse {
  status: "ok" | "failed";
  message?: string;
}

// Production requires an explicit positive response. Development can omit the key.
export async function verifyCaptcha(token: string | undefined, remoteIp?: string): Promise<boolean> {
  if (!allowed("captcha")) return false;
  if (!config.smartCaptchaServerKey) return config.nodeEnv !== "production";
  if (!token) return false;

  const body = new URLSearchParams({ secret: config.smartCaptchaServerKey, token });
  if (remoteIp && !strict()) body.set("ip", remoteIp);

  try {
    const res = await transport("captcha")(VALIDATE_URL, {
      method: "POST", redirect: "error",
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as SmartCaptchaResponse;
    if(data.status!=="ok")return false;
    const key="captcha:"+createHmac("sha256",config.csrfSecret).update(token).digest("hex");
    return (await prisma.$executeRaw`INSERT INTO "ShieldWindow" ("key","until") VALUES
      (${key},NOW()+interval '15 minutes') ON CONFLICT DO NOTHING`)===1;
  } catch {
    console.warn("[captcha] validation unavailable");
    return false;
  }
}
