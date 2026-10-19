import { createHash, timingSafeEqual } from "crypto";

/**
 * Сравнение секретов за постоянное время: обычное `===` прерывается на первом несовпавшем
 * символе, и по времени ответа секрет можно подбирать посимвольно. Хэшируем обе строки,
 * чтобы длины всегда совпадали и длина секрета тоже не утекала.
 */
export function safeEqual(provided: unknown, expected: string | undefined): boolean {
  if (typeof provided !== "string" || !expected) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
