import { config } from "../config";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface TurnstileResponse {
  success: boolean;
  "error-codes"?: string[];
}

/**
 * Возвращает true, если капчу можно считать пройденной.
 * Если TURNSTILE_SECRET_KEY не задан (например, в dev-окружении), проверка пропускается.
 */
export async function verifyTurnstile(token: string | undefined, remoteIp?: string): Promise<boolean> {
  if (!config.turnstileSecretKey) return true;
  if (!token) return false;

  const body = new URLSearchParams({ secret: config.turnstileSecretKey, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);

  const res = await fetch(VERIFY_URL, { method: "POST", body });
  if (!res.ok) return false;

  const data = (await res.json()) as TurnstileResponse;
  return data.success === true;
}
