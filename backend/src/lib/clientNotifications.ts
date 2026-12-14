import {safeError} from "../lib/processSafety";
import { prisma } from "../db";
import { config } from "../config";
import { CONTACTS } from "../content/siteContent";
import { BookingWithRelations, registerNotifyHandlers } from "./notify";
import { telegramSendMessage } from "./telegramApi";
import { vkSendMessage } from "./vkApi";
import { maxSendMessage } from "./maxApi";

function bookingSummary(b: BookingWithRelations): string {
  const start = new Date(b.startAt).toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
    dateStyle: "short",
    timeStyle: "short",
  });
  return `${b.service.name}, ${start}`;
}

function timeLabel(iso: Date): string {
  return iso.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" });
}

async function notifyClient(b: BookingWithRelations, text: string): Promise<void> {
  // Сначала чат, из которого создана запись: клиент с этим телефоном мог быть в базе раньше
  // (записывался на сайте), и к нему ещё не привязан мессенджер
  const telegramId = b.channel === "telegram" ? b.channelUserId ?? b.client.telegramId : null;
  const vkId = b.channel === "vk" ? b.channelUserId ?? b.client.vkId : null;
  const maxId = b.channel === "max" ? b.channelUserId ?? b.client.maxId : null;
  if (telegramId) {
    await telegramSendMessage(telegramId, text);
  } else if (vkId) {
    await vkSendMessage(Number(vkId), text);
  } else if (maxId) {
    await maxSendMessage(maxId, text);
  }
  // site/phone — нет канала для проактивного сообщения, клиент узнаёт по звонку.
}

/**
 * Проактивные уведомления клиенту в тот же мессенджер-канал, откуда пришла запись:
 * подтверждение/отклонение администратором, авто-отмена по таймауту. Регистрируется
 * в backend-процессе (index.ts) — независимо от того, где физически поднят polling
 * клиентского бота (см. clientBotRunner.ts), отправка сообщений тем же токеном не требует
 * того же процесса.
 */
export function registerClientNotifications(): void {
  registerNotifyHandlers({
    onBookingConfirmed: (b) =>
      notifyClient(b, `✅ Ваша запись №${b.id} подтверждена!\n\n${bookingSummary(b)}`),
    onBookingRejected: (b) =>
      notifyClient(
        b,
        `❌ Ваша запись №${b.id} отклонена администратором.` +
          (b.cancelReason ? `\nПричина: ${b.cancelReason}` : "") +
          `\n\n${bookingSummary(b)}`
      ),
    onBookingCancelled: (b) =>
      notifyClient(
        b,
        `❌ Ваша запись №${b.id} отменена администратором.` +
          (b.cancelReason ? `\nПричина: ${b.cancelReason}` : "") +
          `\n\n${bookingSummary(b)}`
      ),
    onBookingAutoCancelled: (b) =>
      notifyClient(
        b,
        `⏱ Мастер не успел подтвердить вашу запись №${b.id} (${bookingSummary(b)}), поэтому она отменена.\n\n` +
          `Позвоните нам: ${CONTACTS.phone} — возможно, это время ещё свободно.`
      ),
  });
}

/**
 * Напоминание за config.reminderHoursBefore часов до визита: подтверждённые записи, до начала
 * которых осталось не больше этого срока, а напоминание ещё не отправлялось. Вызывается по
 * расписанию (см. scheduler.ts, раз в несколько минут) — не привязано к notify-событиям,
 * поэтому идемпотентность обеспечивается полем reminderSentAt.
 */
export async function sendTodayReminders(): Promise<number> {
  const now = new Date();
  const leadMs = config.reminderHoursBefore * 3600_000;

  const bookings = await prisma.booking.findMany({
    where: {
      status: "confirmed",
      reminderSentAt: null,
      startAt: { gt: now, lte: new Date(now.getTime() + leadMs) },
    },
    include: { client: true, service: true },
  });

  let sent = 0;
  for (const booking of bookings) {
    // Подтверждена уже внутри этого срока — клиент только что получил сообщение с временем визита
    if (booking.confirmedAt && booking.startAt.getTime() - booking.confirmedAt.getTime() < leadMs) {
      await prisma.booking.update({ where: { id: booking.id }, data: { reminderSentAt: now } });
      continue;
    }
    try {
      await notifyClient(
        booking,
        `🔔 Напоминание: сегодня в ${timeLabel(booking.startAt)} у вас запись на «${booking.service.name}». Ждём вас!`
      );
      await prisma.booking.update({ where: { id: booking.id }, data: { reminderSentAt: new Date() } });
      sent += 1;
    } catch (err) {
      safeError("clientNotifications");
    }
  }

  return sent;
}
