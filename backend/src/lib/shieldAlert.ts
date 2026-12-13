import { maxSendMessage } from "./maxApi";

const delivery = new Map<string,{state:string; at:number; sent:boolean}>();

export async function alert(key: string, state: string, now = Date.now()) {
  const recipient = process.env.SHIELD_MAX_ADMIN_ID;
  if (!recipient || !/^[1-9]\d{0,18}$/.test(recipient)) return;
  const old = delivery.get(key);
  const healthy = state === "ok";
  if (!old && healthy) return;
  if (old && ((old.sent && old.state === state) || now - old.at < 60000)) return;
  const item = {state, at:now, sent:false};
  delivery.set(key,item);
  const level = healthy ? "Восстановлено" :
    ["identity","webhook","unauthorized"].includes(state) ? "Критично" : "Предупреждение";
  const text = `SlotGuard · ${level} · ${key} · ${state}. Проверьте раздел Безопасность и журнал процесса.`;
  try {
    item.sent = Boolean(await maxSendMessage(recipient,text));
  } catch { item.sent = false; }
  if (!item.sent) console.warn("Shield alert delivery failed",key);
}
