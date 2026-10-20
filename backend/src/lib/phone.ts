/**
 * Приводит российский номер к виду +7XXXXXXXXXX: «8 953 550-47-30», «+7 (953) 550-47-30» и
 * «9535504730» — один и тот же клиент. По телефону система узнаёт клиента (первый визит,
 * «Приведи друга»), поэтому все входящие номера проходят через эту функцию.
 * Номер, который не похож на российский мобильный/городской, возвращается как есть (без пробелов по краям).
 */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")) return `+7${digits.slice(1)}`;
  if (digits.length === 10 && digits[0] === "9") return `+7${digits}`;
  return raw.trim();
}

/** Российский номер: после приведения — ровно +7 и 10 цифр. */
export function isRussianPhone(raw: string): boolean {
  return /^\+7\d{10}$/.test(normalizePhone(raw));
}
