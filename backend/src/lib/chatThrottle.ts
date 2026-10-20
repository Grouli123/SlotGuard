/**
 * Защита ботов от флуда: один пользователь не может слать боту бесконечный поток сообщений
 * и нажатий — каждое тянет запросы к API и ответы, а у Telegram/VK/MAX общий лимит отправки
 * на бота (флуд одного клиента замедлил бы ответы всем). Окно: MAX_EVENTS за WINDOW_MS на чат;
 * лишнее молча отбрасывается, предупреждение — один раз за окно.
 */
const WINDOW_MS = 30_000;
const MAX_EVENTS = 25;

const counters = new Map<string, { start: number; count: number; warned: boolean }>();

/** "ok" — обработать; "warn" — отбросить и один раз предупредить; "drop" — молча отбросить. */
export function throttleChat(channel: string, chatId: string | number): "ok" | "warn" | "drop" {
  const key = `${channel}:${chatId}`;
  const now = Date.now();
  let c = counters.get(key);
  if (!c || now - c.start > WINDOW_MS) {
    c = { start: now, count: 0, warned: false };
    counters.set(key, c);
    if (counters.size > 20_000) counters.delete(counters.keys().next().value as string);
  }
  c.count += 1;
  if (c.count <= MAX_EVENTS) return "ok";
  if (!c.warned) {
    c.warned = true;
    return "warn";
  }
  return "drop";
}

export const THROTTLE_MESSAGE = "Слишком много сообщений подряд. Подождите полминуты и продолжите.";

/** Чат уже превысил лимит в текущем окне (без учёта нового события) — для команд бота. */
export function isChatThrottled(channel: string, chatId: string | number): boolean {
  const c = counters.get(`${channel}:${chatId}`);
  return !!c && Date.now() - c.start <= WINDOW_MS && c.count >= MAX_EVENTS;
}
