import { Channel, Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "./httpError";

/**
 * Защита расписания от ложных заявок (конкуренты, спам): чёрный список и лимиты на аккаунт
 * мессенджера. Лимиты по IP для ботов не работают (боты ходят с адреса сервера), а телефон
 * в боте можно ввести любой — поэтому считаем заявки по аккаунту Telegram/VK/MAX.
 */
export type BlockKind = "phone" | "telegram" | "vk" | "max";

/** Не больше неподтверждённых заявок с одного аккаунта мессенджера одновременно. */
export const MAX_PENDING_PER_ACCOUNT = 2;
/** Не больше заявок с одного аккаунта мессенджера за сутки (включая отменённые). */
export const MAX_BOOKINGS_PER_ACCOUNT_PER_DAY = 5;

type Db = Prisma.TransactionClient | typeof prisma;

/** Нейтральный текст: не подсказываем спамеру, что именно сработало. */
const BLOCKED_MESSAGE = "Онлайн-запись с этого номера или аккаунта недоступна. Позвоните нам, пожалуйста.";

export async function assertNotBlocked(db: Db, phone: string, channel: Channel, channelUserId?: string | null) {
  const conditions: { kind: string; value: string }[] = [{ kind: "phone", value: phone }];
  if (channelUserId && (channel === "telegram" || channel === "vk" || channel === "max")) {
    conditions.push({ kind: channel, value: channelUserId });
  }
  const hit = await db.blockedContact.findFirst({ where: { OR: conditions } });
  if (hit) throw new HttpError(403, BLOCKED_MESSAGE, "BLOCKED");
}

export async function assertAccountLimits(db: Db, channel: Channel, channelUserId?: string | null) {
  if (!channelUserId) return;
  const [pending, today] = await Promise.all([
    db.booking.count({ where: { channel, channelUserId, status: "pending_confirmation" } }),
    db.booking.count({ where: { channel, channelUserId, createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } } }),
  ]);
  if (pending >= MAX_PENDING_PER_ACCOUNT) {
    throw new HttpError(429, "Too many pending bookings for this account", "TOO_MANY_PENDING");
  }
  if (today >= MAX_BOOKINGS_PER_ACCOUNT_PER_DAY) {
    throw new HttpError(429, "Слишком много заявок за сутки. Позвоните нам, пожалуйста.", "TOO_MANY_BOOKINGS");
  }
}
