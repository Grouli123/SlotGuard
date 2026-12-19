import { setTimeout as sleep } from "node:timers/promises";

const website = "https://lavie-massage.ru/#booking";
const menu = {
  inline_keyboard: [
    [{ text: "Услуги и цены", callback_data: "info:prices" }],
    [{ text: "Адрес и контакты", callback_data: "info:contacts" }],
    [{ text: "Записаться", url: website }],
  ],
};
const welcome = "Массажный кабинет «Ла Ви»\nВыберите раздел. Запись доступна только на сайте.";
const privacy = "Это справочный бот. Не отправляйте сюда имя, телефон или другие личные данные. Для записи и передачи контактных данных, пожалуйста, воспользуйтесь формой на нашем сайте.";

export function publicPages(
  services: readonly { name: string; durationMinutes: number; price: number }[],
  contacts: { address: string; phone: string; hours: string; email: string },
) {
  const prices = [
    "Услуги и цены",
    ...services.map((s) => `${s.name} · ${s.durationMinutes} мин · ${s.price} ₽`),
    "Актуальные цены и свободное время смотрите на сайте.",
  ].join("\n");
  const address = [contacts.address, contacts.hours, contacts.phone, contacts.email].join("\n");
  if (
    !services.length ||
    !contacts.address ||
    !contacts.phone ||
    Math.max(prices.length, address.length) > 4096
  )
    throw Error("Invalid public catalog");
  return { prices, address };
}

type Pages = ReturnType<typeof publicPages>;
type Method = "getUpdates" | "sendMessage" | "answerCallbackQuery";
type Call = (method: Method, body: Record<string, unknown>) => Promise<unknown>;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// No chat map, conversation state, backend client, analytics or user-derived output.
export async function reply(update: unknown, pages: Pages, call: Call) {
  if (!object(update)) return;
  const query = update.callback_query;
  if (query !== undefined && !object(query)) return;
  const message = query ? query.message : update.message;
  if (!object(message) || !object(message.chat) || message.chat.type !== "private") return;
  const id = message.chat.id;
  const sender = query ? query.from : message.from;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    !object(sender) ||
    sender.id !== id ||
    sender.is_bot !== false
  )
    return;
  const send = (text: string, markup: object = menu) =>
    call("sendMessage", {
      chat_id: id,
      text,
      reply_markup: markup,
      link_preview_options: { is_disabled: true },
    });
  if (query) {
    if (typeof query.id !== "string" || !query.id || query.id.length > 128) return;
    await call("answerCallbackQuery", { callback_query_id: query.id });
    if (query.data === "info:prices") await send(pages.prices);
    else if (query.data === "info:contacts") await send(pages.address);
    else await send(welcome); // Old buttons can never operate on a booking.
    return;
  }
  if (message.contact || typeof message.text==="string" && !message.text.startsWith("/") && message.text.length>80) {
    await send(privacy);return;
  }
  if(typeof message.text!=="string")return;
  switch (message.text.trim().toLowerCase()) {
    case "/start":
      // Remove any persistent contact-sharing keyboard left by the former booking flow.
      await send(privacy, { remove_keyboard: true });
      await send(welcome);
      break;
    case "услуги":
    case "цены":
    case "услуги и цены":
    case "💆 услуги и цены":
      await send(pages.prices);
      break;
    case "адрес":
    case "контакты":
    case "адрес и контакты":
    case "📍 контакты":
      await send(pages.address);
      break;
    case "записаться":
    case "📅 записаться":
      await send(welcome);
      break;
    default:
      if(!message.text.startsWith("/")) await send(privacy);
  }
}

export async function runInfo(token: string, pages: Pages, stop: AbortSignal) {
  const call: Call = async (method, body) => {
    stop.throwIfAborted();
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop, AbortSignal.timeout(method === "getUpdates" ? 35000 : 8000)]),
    });
    const data: unknown = await res.json();
    if (!res.ok || !object(data) || data.ok !== true) throw Error("Telegram unavailable");
    return method === "getUpdates" ? data.result : undefined;
  };
  let offset = 0;
  let delay = 1000;
  while (!stop.aborted) {
    try {
      // A single update per request limits the lifetime of incoming private data.
      const batch = await call("getUpdates", {
        offset,
        limit: 1,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      });
      if (!Array.isArray(batch)) throw Error("Invalid batch");
      for (const update of batch) {
        if (stop.aborted) return;
        if (
          !object(update) ||
          typeof update.update_id !== "number" ||
          !Number.isSafeInteger(update.update_id)
        )
          throw Error("Invalid update");
        if (update.update_id < offset) continue;
        offset = update.update_id + 1;
        await reply(update, pages, call);
      }
      delay = 1000;
    } catch {
      if (stop.aborted) return;
      if (delay === 1000) console.warn("Telegram info temporarily unavailable");
      await sleep(delay, undefined, { signal: stop }).catch(() => undefined);
      delay = Math.min(delay * 2, 60000);
    }
  }
}
