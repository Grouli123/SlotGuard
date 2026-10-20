/**
 * Пароль администратора: не короче 12 символов и не из списка общеизвестных — в том числе
 * учебного пароля из prisma/seed.ts, который виден всем, у кого есть код проекта.
 */
export const MIN_ADMIN_PASSWORD_LENGTH = 12;

const KNOWN_WEAK = [
  "changeme123",
  "changeme1234",
  "password1234",
  "qwerty123456",
  "123456789012",
  "admin1234567",
  "administrator",
  "lavie1234567",
  "slotguard123",
];

export function isWeakAdminPassword(password: string, login?: string): boolean {
  const p = password.toLowerCase();
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) return true;
  if (KNOWN_WEAK.includes(p)) return true;
  if (login && p.includes(login.toLowerCase())) return true;
  if (/^(.)\1+$/.test(password)) return true; // «aaaaaaaaaaaa»
  return false;
}

/** Текст ошибки для нового пароля или null, если пароль подходит. */
export function newPasswordProblem(password: string, login: string): string | null {
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) return `Пароль должен быть не короче ${MIN_ADMIN_PASSWORD_LENGTH} символов`;
  if (isWeakAdminPassword(password, login)) return "Пароль слишком простой или содержит логин — придумайте другой";
  return null;
}
