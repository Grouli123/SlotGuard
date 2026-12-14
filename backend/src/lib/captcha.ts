import {transport,allowed,strict} from "../shield/policy";
import { config } from "../config";

// Передача разрешается только политикой интеграций.
// (раньше использовался Cloudflare Turnstile). Документация: yandex.cloud/ru/docs/smartcaptcha
const VALIDATE_URL = "https://smartcaptcha.yandexcloud.net/validate";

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
    return data.status === "ok";
  } catch {
    console.warn("[captcha] validation unavailable");
    return false;
  }
}
