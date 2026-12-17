// MAX message buttons send their displayed text. Do not rely on slash rendering.
const rows = [
  [["status", "Состояние"], ["security", "Безопасность"], ["incidents", "Инциденты"]],
  [["server", "Сервер"], ["database", "База данных"], ["backup", "Копии"]],
  [["firewall", "Фаервол"], ["waf", "WAF"], ["integrity", "Целостность"]],
  [["bots", "Боты"], ["localization", "Локализация"], ["updates", "Обновления"]],
  [["check", "Проверить"], ["uptime", "Время работы"], ["help", "Помощь"]],
] as const;

export function adminKeyboard() {
  const buttons = rows.map(row => row.map(([,text]) => ({ type: "message", text })));
  return { type: "inline_keyboard", payload: { buttons } };
}

const commands = new Map<string,string>([["/start", "start"]]);
for (const [command, label] of rows.flat()) {
  commands.set(label, command);
  commands.set("/" + command, command);
}

export function parseAdminCommand(text: string) {
  const value = text.trim();
  const command = commands.get(value);
  if (command) return { command, page: 1 };
  const page = /^\/incidents ([1-9]|1\d|20)$/.exec(value);
  return page ? { command: "incidents", page: Number(page[1]) } : null;
}
