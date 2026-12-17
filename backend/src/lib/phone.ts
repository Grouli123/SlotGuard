/**
 * Приводит российский номер к виду +7XXXXXXXXXX: «8 953 550-47-30», «+7 (953) 550-47-30» и
 * «9535504730» — один и тот же клиент. По телефону система узнаёт клиента (первый визит,
 * «Приведи друга»), поэтому все входящие номера проходят через эту функцию.
 * Номер, который не похож на российский мобильный/городской, возвращается как есть (без пробелов по краям).
 */
export function normalizePhone(raw: string): string {
  if (!isPhone(raw)) return raw.trim();
  if (raw.trim().startsWith("+") && !raw.trim().startsWith("+7")) return raw.trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")) return `+7${digits.slice(1)}`;
  if (digits.length === 10 && digits[0] === "9") return `+7${digits}`;
  return raw.trim();
}

// Validate before stripping punctuation. Allow one parenthesized area code and
// international numbers for manual entries, but no control characters or extensions.
export function isPhone(raw: string): boolean {
  if (raw.length > 30 || /[^0-9+ ()\u00a0-]/.test(raw)) return false;
  const compact = raw.replace(/[ \u00a0]/g, "");
  if (!/^\+?(?:\d{1,3}-?)?\(\d{2,5}\)-?\d+(?:-\d+)*$/.test(compact) && !/^\+?\d+(?:-\d+)*$/.test(compact))
    return false;
  const digits = compact.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return false;
  if (compact.startsWith("+7")) return digits.length === 11;
  return !compact.startsWith("+0");
}

/** Российский номер: после приведения — ровно +7 и 10 цифр. */
export function isRussianPhone(raw: string): boolean {
  return (
    isPhone(raw) &&
    (!raw.trim().startsWith("+") || raw.trim().startsWith("+7")) &&
    /^\+7\d{10}$/.test(normalizePhone(raw))
  );
}

/** «+7 (953) 550-47-30» — как в форме на сайте. Нероссийский номер возвращается как есть. */
export function formatPhone(raw: string): string {
  const n = normalizePhone(raw);
  const m = /^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(n);
  return m ? `+7 (${m[1]}) ${m[2]}-${m[3]}-${m[4]}` : n;
}
