/**
 * Блокировка перебора пароля по логину администратора — в дополнение к лимиту по IP.
 * Лимит по IP не спасает от перебора с многих адресов, а за туннелем/прокси все запросы
 * приходят с одного адреса. После MAX_FAILURES неудач подряд вход по этому логину закрыт
 * на LOCK_MINUTES. Хранится в памяти процесса (один процесс backend) — перезапуск сбрасывает.
 */
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const failures = new Map<string, { count: number; lockedUntil: number }>();

function key(login: string) {
  return login.trim().toLowerCase();
}

/** Минут до снятия блокировки или 0, если вход разрешён. */
export function loginLockedMinutes(login: string): number {
  const entry = failures.get(key(login));
  if (!entry || entry.lockedUntil <= Date.now()) return 0;
  return Math.ceil((entry.lockedUntil - Date.now()) / 60_000);
}

export function registerLoginFailure(login: string): void {
  const k = key(login);
  const entry = failures.get(k) ?? { count: 0, lockedUntil: 0 };
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) entry.count = 0; // блокировка истекла — счёт заново
  entry.count += 1;
  if (entry.count >= MAX_FAILURES) entry.lockedUntil = Date.now() + LOCK_MINUTES * 60_000;
  failures.set(k, entry);
  if (failures.size > 10_000) failures.delete(failures.keys().next().value as string);
}

export function registerLoginSuccess(login: string): void {
  failures.delete(key(login));
}
