import { prisma } from "../db";
import { BookingWithRelations, registerNotifyHandlers } from "./notify";
import { telegramSendMessage } from "./telegramApi";
import { vkSendMessage } from "./vkApi";
import { maxSendMessage } from "./maxApi";

function bookingSummary(b: BookingWithRelations): string {
  const start = new Date(b.slot.startAt).toLocaleString("ru-RU", {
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
  if (b.channel === "telegram" && b.client.telegramId) {
    await telegramSendMessage(b.client.telegramId, text);
  } else if (b.channel === "vk" && b.client.vkId) {
    await vkSendMessage(Number(b.client.vkId), text);
  } else if (b.channel === "max" && b.client.maxId) {
    await maxSendMessage(b.client.maxId, text);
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
        `⏱ Ваша запись №${b.id} автоматически отменена — вы не успели её подтвердить вовремя.\n\n${bookingSummary(b)}`
      ),
  });
}

/**
 * Напоминание в день записи: подтверждённые записи, у которых визит сегодня и ещё не наступил,
 * а напоминание ещё не отправлялось. Вызывается по расписанию (см. scheduler.ts) — не привязано
 * к notify-событиям, поэтому идемпотентность обеспечивается полем reminderSentAt.
 */
export async function sendTodayReminders(): Promise<number> {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60_000);

  const bookings = await prisma.booking.findMany({
    where: {
      status: "confirmed",
      reminderSentAt: null,
      slot: { startAt: { gte: now, lt: todayEnd } },
    },
    include: { client: true, service: true, slot: true },
  });

  let sent = 0;
  for (const booking of bookings) {
    try {
      await notifyClient(
        booking,
        `🔔 Напоминание: сегодня в ${timeLabel(booking.slot.startAt)} у вас запись на «${booking.service.name}». Ждём вас!`
      );
      await prisma.booking.update({ where: { id: booking.id }, data: { reminderSentAt: new Date() } });
      sent += 1;
    } catch (err) {
      console.error(`Failed to send reminder for booking ${booking.id}:`, err);
    }
  }

  return sent;
}
