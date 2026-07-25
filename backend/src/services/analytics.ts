import { prisma } from "../db";

export interface ChannelStats {
  channel: string;
  total: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  autoCancelled: number;
  conversionRatePercent: number;
}

/**
 * Заявки по каналам за период: сколько дошло до подтверждения, сколько отвалилось.
 * Период считается по дате приёма (slot.startAt), а не по дате создания заявки — так
 * «статистика за день/неделю/...» отражает реальную нагрузку и выручку на эти даты.
 */
export async function getBookingAnalytics(from: Date, to: Date): Promise<ChannelStats[]> {
  const bookings = await prisma.booking.findMany({
    where: { slot: { startAt: { gte: from, lt: to } } },
    select: { channel: true, status: true, cancelReason: true },
  });

  const byChannel = new Map<string, ChannelStats>();

  for (const b of bookings) {
    let stats = byChannel.get(b.channel);
    if (!stats) {
      stats = {
        channel: b.channel,
        total: 0,
        confirmed: 0,
        pending: 0,
        cancelled: 0,
        autoCancelled: 0,
        conversionRatePercent: 0,
      };
      byChannel.set(b.channel, stats);
    }

    stats.total += 1;
    if (b.status === "confirmed") stats.confirmed += 1;
    else if (b.status === "pending_confirmation") stats.pending += 1;
    else if (b.status === "cancelled") {
      stats.cancelled += 1;
      if (b.cancelReason?.includes("авто-отмена")) stats.autoCancelled += 1;
    }
  }

  for (const stats of byChannel.values()) {
    stats.conversionRatePercent = stats.total > 0 ? Math.round((stats.confirmed / stats.total) * 1000) / 10 : 0;
  }

  return Array.from(byChannel.values()).sort((a, b) => b.total - a.total);
}

export interface ServiceStats {
  serviceId: number;
  serviceName: string;
  total: number;
  confirmed: number;
}

/** Заявки по услугам за период (по дате приёма) — какие услуги пользуются наибольшим спросом. */
export async function getServiceAnalytics(from: Date, to: Date): Promise<ServiceStats[]> {
  const bookings = await prisma.booking.findMany({
    where: { slot: { startAt: { gte: from, lt: to } } },
    select: { serviceId: true, status: true, service: { select: { name: true } } },
  });

  const byService = new Map<number, ServiceStats>();
  for (const b of bookings) {
    let stats = byService.get(b.serviceId);
    if (!stats) {
      stats = { serviceId: b.serviceId, serviceName: b.service.name, total: 0, confirmed: 0 };
      byService.set(b.serviceId, stats);
    }
    stats.total += 1;
    if (b.status === "confirmed") stats.confirmed += 1;
  }

  return Array.from(byService.values()).sort((a, b) => b.total - a.total);
}

/** Выручка за период — сумма цен услуг по подтверждённым записям с приёмом в этом периоде. */
export async function getRevenue(from: Date, to: Date): Promise<number> {
  const bookings = await prisma.booking.findMany({
    where: { status: "confirmed", slot: { startAt: { gte: from, lt: to } } },
    select: { service: { select: { price: true } } },
  });
  return bookings.reduce((sum, b) => sum + Number(b.service.price), 0);
}
