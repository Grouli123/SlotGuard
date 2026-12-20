import { safeError } from "../lib/processSafety";
import { prisma } from "../db";
import { settings } from "../services/privacy";
import { CONTACTS } from "../content/siteContent";
import { BookingWithRelations, registerNotifyHandlers } from "./notify";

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

async function notifyClient(b: BookingWithRelations, text: string): Promise<void> {
  const vkId = b.channel === "vk" ? b.channelUserId : null;
  const maxId = b.channel === "max" ? b.channelUserId : null;
  if (vkId) {
    await vkSendMessage(Number(vkId), text);
  } else if (maxId) {
    await maxSendMessage(maxId, text);
  }
  // site/phone — нет канала для проактивного сообщения, клиент узнаёт по звонку.
}

// Transactional delivery only. The programme terms are shown on request.
export async function sendCode(channel:string,user:string,code:string,prefix=""){
 const opts={columns:1,options:[
 {label:"🎁 Мой код",value:"invite:code"},
 {label:"📤 Поделиться приглашением",value:"invite:share"},
 {label:"💰 Мои бонусы",value:"invite:bonuses"},
 {label:"📋 Условия программы",value:"invite:rules"},
 {label:"📅 Записаться ещё раз",value:"menu:book"}]};
 const text=prefix+"Ваш персональный код приглашения:\n"+code;
 try{
   if(channel==="vk")return !!await vkSendMessage(Number(user),text,opts);
   if(channel==="max")return !!await maxSendMessage(user,text,opts);
 }catch{safeError("invite delivery")}
 return false;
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
    onBookingConfirmed: async b=>{
      const when=new Date(b.startAt);
      const opts={timeZone:"Europe/Moscow"} as const;
      const title=`✅ Ваша запись №${b.id} подтверждена!\n\n💆 ${b.service.name}\n📅 ${when.toLocaleDateString("ru-RU",{...opts,dateStyle:"long"})}\n🕐 ${when.toLocaleTimeString("ru-RU",{...opts,timeStyle:"short"})}`;
      if(!b.issuedCode||!b.channelUserId)return notifyClient(b,title);
      if(!await sendCode(b.channel,b.channelUserId,b.issuedCode,title+"\n\n"))safeError("confirmation delivery");
    },
    onBookingRejected: (b) =>
      notifyClient(b, `❌ Ваша запись №${b.id} отклонена администратором.` + `\n\n${bookingSummary(b)}`),
    onBookingCancelled: (b) =>
      notifyClient(b, `❌ Ваша запись №${b.id} отменена администратором.` + `\n\n${bookingSummary(b)}`),
    onBookingAutoCancelled: (b) =>
      notifyClient(
        b,
        `⏱ Мастер не успел подтвердить вашу запись №${b.id} (${bookingSummary(b)}), поэтому она отменена.\n\n` +
          `Позвоните нам: ${CONTACTS.phone} — возможно, это время ещё свободно.`,
      ),
  });
}

// Claim before network IO. An interrupted or ambiguous send needs manual review.
export async function sendTodayReminders(now = new Date()) {
  const cfg = await settings();
  if (!cfg.reminders) return 0;
  let sent = 0;
  const hour = 3600000;
  const rows = await prisma.booking.findMany({
    where: {
      status: "confirmed",
      visitedAt: null,
      reminderSentAt: null,
      channel: { in: ["vk", "max"] },
      channelUserId: { not: null },
      startAt: { gt: now, lte: new Date(+now + Math.max(...cfg.hours) * hour) },
    },
  });
  for (const row of rows) {
    const hours = [...cfg.hours].sort((a, b) => a - b).find((h) => +row.startAt - +now <= h * hour);
    if (!hours || +(row.confirmedAt ?? row.createdAt) > +row.startAt - hours * hour) continue;
    const key = row.channel + ":" + row.channelUserId;
    if (await prisma.reminderStop.findUnique({ where: { key } })) continue;
    const unique = { bookingId: row.id, start: row.startAt, hours };
    await prisma.visitNotice.createMany({ data: [{ ...unique, status: "queued" }], skipDuplicates: true });
    const notice = await prisma.visitNotice.findUniqueOrThrow({ where: { bookingId_start_hours: unique } });
    const lease = await prisma.visitNotice.updateMany({
      where: {
        id: notice.id,
        attempts: { lt: 3 },
        OR: [{ status: "queued" }, { status: "failed", updated: { lte: new Date(+now - 300000) } }],
      },
      data: { status: "sending", attempts: { increment: 1 } },
    });
    if (!lease.count) continue;
    let status = "skipped";
    try {
      if (
        (await prisma.booking.count({
          where: {
            id: row.id,
            status: "confirmed",
            startAt: row.startAt,
            channelUserId: row.channelUserId,
            visitedAt: null,
          },
        })) &&
        !(await prisma.reminderStop.findUnique({ where: { key } }))
      ) {
        const when = row.startAt.toLocaleString("ru-RU", {
          timeZone: "Europe/Moscow",
          dateStyle: "short",
          timeStyle: "short",
        });
        const text =
          "Ла Ви · напоминание о записи " +
          when +
          " МСК. Для отмены свяжитесь с мастером. Отключение — в разделе «Мои данные».";
        const delivered =
          row.channel === "vk"
            ? await vkSendMessage(Number(row.channelUserId), text)
            : await maxSendMessage(row.channelUserId!, text);
        status = delivered ? "sent" : "failed";
        if (delivered) sent++;
      }
    } catch {
      status = "unknown";
      safeError("reminder");
    }
    await prisma.visitNotice.update({ where: { id: notice.id }, data: { status } });
  }
  return sent;
}
