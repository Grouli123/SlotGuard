import { config } from "../config";

// Яндекс SmartCaptcha: российский сервис, данные посетителей (IP) не передаются за рубеж
// (раньше использовался Cloudflare Turnstile). Документация: yandex.cloud/ru/docs/smartcaptcha
const VALIDATE_URL = "https://smartcaptcha.yandexcloud.net/validate";

interface SmartCaptchaResponse {
  status: "ok" | "failed";
  message?: string;
}

/**
 * Возвращает true, если капчу можно считать пройденной.
 * Если SMARTCAPTCHA_SERVER_KEY не задан (dev-окружение), проверка пропускается.
 *
 * Если сам сервис капчи недоступен (сетевая ошибка, 5xx), заявку пропускаем — так советует
 * документация Яндекса, чтобы сбой капчи не останавливал запись клиентов. От массового спама
 * в этот момент защищает лимит заявок с одного IP (createBookingRateLimit).
 */
export async function verifyCaptcha(token: string | undefined, remoteIp?: string): Promise<boolean> {
  if (!config.smartCaptchaServerKey) return true;
  if (!token) return false;

  const body = new URLSearchParams({ secret: config.smartCaptchaServerKey, token });
  if (remoteIp) body.set("ip", remoteIp);

  try {
    const res = await fetch(VALIDATE_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.error(`[captcha] SmartCaptcha validate HTTP ${res.status} — заявка пропущена без проверки`);
      return true;
    }
    const data = (await res.json()) as SmartCaptchaResponse;
    return data.status === "ok";
  } catch (err) {
    console.error("[captcha] SmartCaptcha недоступна — заявка пропущена без проверки:", err);
    return true;
  }
}
