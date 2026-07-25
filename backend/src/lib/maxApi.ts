import { config } from "../config";
import { Option } from "../services/bookingConversation";

/**
 * ВНИМАНИЕ: платформа MAX появилась недавно, и на момент разработки не было возможности
 * свериться с окончательной, стабильной версией её Bot API. Реализация ниже сделана по
 * аналогии с Telegram Bot API (MAX публично позиционируется как близкий по духу к нему) —
 * имена полей, путь эндпоинта отправки сообщения и формат клавиатуры/кнопок ДОЛЖНЫ быть
 * сверены с актуальной документацией на dev.max.ru (или откуда платформа её публикует)
 * перед реальным подключением бота. Если схема отличается — правки локализованы в этом
 * файле и в парсинге входящих событий в routes/webhook.ts (обработчик "/max").
 */

interface MaxKeyboardButton {
  text: string;
  type: "callback";
  payload: string;
}

function toMaxButton(o: Option): MaxKeyboardButton {
  return { text: o.label.slice(0, 64), type: "callback", payload: o.value };
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

function buildKeyboard(opts: { options?: Option[]; columns?: number; rows?: Option[][] }): MaxKeyboardButton[][] {
  return opts.rows
    ? opts.rows.map((row) => row.map(toMaxButton))
    : chunk(opts.options ?? [], opts.columns ?? 1).map((row) => row.map(toMaxButton));
}

export async function maxSendMessage(
  chatId: string,
  text: string,
  opts?: { options?: Option[]; columns?: number; rows?: Option[][] }
): Promise<void> {
  if (!config.max.botToken) return;

  const body: Record<string, unknown> = { chat_id: chatId, text };
  if (opts?.rows?.length || opts?.options?.length) {
    body.attachments = [{ type: "inline_keyboard", payload: { buttons: buildKeyboard(opts) } }];
  }

  const url = `${config.max.apiBaseUrl}/messages?access_token=${encodeURIComponent(config.max.botToken)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`MAX sendMessage failed (${res.status}): ${text}`);
  }
}
