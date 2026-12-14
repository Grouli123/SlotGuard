export const titles: Record<string, string> = {
server:"CPU",ram:"Память",disk:"Диск",inodes:"Индексные дескрипторы",network:"Сеть",ssh:"SSH",firewall:"Сетевой экран",waf:"Веб-защита",integrity:"Целостность",updates:"Обновления",containers:"Контейнеры",nginx:"Nginx",certificate:"Сертификаты",vulnerabilities:"Аудит зависимостей",panel:"Админка",fail2ban:"Fail2Ban","host-report":"Отчёт VPS",access:"Попытки входа",egress:"Политика соединений",
  site: "Сайт",
  api: "Backend API",
  postgres: "PostgreSQL",
  admin: "Telegram Admin",
  client: "Telegram Client",
  "admin-poll": "Опрос Telegram Admin",
  "client-poll": "Опрос Telegram Client",
  max: "MAX Client",
  vk: "VK",
  "max-admin": "MAX Admin",
  "max-hook": "Webhook MAX Admin",
  inbox: "Очередь webhook",
  shield: "Security Shield",
  backup: "Резервная копия",
  "shield-abuse": "Порог запросов",
  "shield-delivery": "Доставка уведомлений",
  "shield-commands": "Очередь команд",
};
export const issues: Record<string, string> = {
  warning:"Проверьте показатель на VPS",
  unauthorized: "Ошибка авторизации",
  forbidden: "Доступ запрещён",
  conflict: "Конфликт опроса",
  webhook: "Неожиданный webhook",
  identity: "Не совпадает ID",
  network: "Нет связи",
  limited: "Превышен лимит",
  failed: "Ошибка обработки",
  unknown: "Нет данных",
  stale: "Данные устарели",
  unverified: "Не проверено",
  error: "Ошибка API",
  repeats: "Частые повторы",
  invalid: "Отклонены запросы",
  overload: "Переполнение очереди",
  restore: "Ошибка восстановления",
  missing: "Нет отчёта о копии",
};
export const moscow = (date: Date | null | undefined) =>
  date ? date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "нет данных";
export function describe(kind: string) {
  return Object.hasOwn(issues,kind) ? issues[kind] : "Техническая ошибка";
}
export function advice(source: string, kind: string) {
  if (source === "backup") return "Проверьте журнал копирования и тест восстановления.";
  if (kind === "conflict") return "Сверьте число процессов опроса. Конфликт сам по себе не подтверждает утечку.";
  if (kind === "webhook" || kind === "identity") return "Сверьте подписки и ID в кабинете провайдера.";
  if (["unauthorized", "forbidden"].includes(kind)) return "Проверьте права интеграции и срок действия ключа.";
  if (source === "shield") return "Сверьте историю перезапусков и внешний монитор доступности.";
  if (source === "postgres") return "Проверьте доступность базы и свободное место.";
  return "Проверьте раздел «Безопасность» и журнал компонента.";
}
export function alertText(
  i: { id: string; source: string; severity: string; firstAt: Date; recoveredAt: Date | null; kind: string },
  recovered: boolean,
) {
  const level = i.severity === "critical" ? "Критично" : "Предупреждение";
  return [
    "Ла Ви · SlotGuard",
    recovered ? "Восстановлено · " + level : level,
    Object.hasOwn(titles,i.source) ? titles[i.source] : "Компонент",
    (recovered ? "Было — " : "") + describe(i.kind),
    moscow(recovered ? i.recoveredAt : i.firstAt) + " МСК",
    "ID " + (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(i.id) ? i.id : "—"),

  ].join("\n");
}
