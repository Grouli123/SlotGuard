// MAX message buttons send their displayed text. Do not rely on slash rendering.
export const rows = [
  [["status", "Общий статус"], ["security", "Безопасность"]],
  [["incidents", "Инциденты"], ["database", "База данных"]],
  [["backup", "Резервные копии"], ["bots", "Боты"]],
  [["check", "Проверка системы"], ["help", "Помощь"]],
] as const;

export function adminKeyboard() {
  const buttons = rows.map(row => row.map(([,text]) => ({ type: "message", text })));
  return { type: "inline_keyboard", payload: { buttons } };
}

const commands = new Map<string,string>([["/start", "start"]]);
// Keep existing messages and manual diagnostics usable without advertising them.
for (const [command, label] of Object.entries({
  status:"Состояние", backup:"Копии", check:"Проверить", server:"Сервер",
  firewall:"Фаервол", waf:"WAF", integrity:"Целостность", localization:"Локализация",
  updates:"Обновления", uptime:"Время работы"
})) {
  commands.set(label, command);
  commands.set("/" + command, command);
}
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
