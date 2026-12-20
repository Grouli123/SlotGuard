import {safeError} from "../lib/processSafety";
import { Booking, Channel, Client, Service } from "@prisma/client";

export type BookingWithRelations = Booking & {
  issuedCode?: string;
  client: Client;
  service: Service;
};

export interface NotifyHandlers {
  onNewPendingBooking?: (booking: BookingWithRelations) => Promise<void> | void;
  onBookingConfirmed?: (booking: BookingWithRelations) => Promise<void> | void;
  onBookingRejected?: (booking: BookingWithRelations) => Promise<void> | void;
  onBookingCancelled?: (booking: BookingWithRelations) => Promise<void> | void;
  onBookingAutoCancelled?: (booking: BookingWithRelations) => Promise<void> | void;
}

type EventName = keyof NotifyHandlers;

// Несколько независимых подписчиков (adminBot уведомляет администратора, clientNotifier —
// клиента), поэтому список слушателей на событие, а не один перезаписываемый обработчик —
// иначе вторая регистрация того же события молча вытесняла бы первую.
const listeners: { [K in EventName]: NonNullable<NotifyHandlers[K]>[] } = {
  onNewPendingBooking: [],
  onBookingConfirmed: [],
  onBookingRejected: [],
  onBookingCancelled: [],
  onBookingAutoCancelled: [],
};

export function registerNotifyHandlers(h: NotifyHandlers) {
  for (const key of Object.keys(h) as EventName[]) {
    const fn = h[key];
    if (fn) (listeners[key] as unknown as ((b: BookingWithRelations) => unknown)[]).push(fn as any);
  }
}

async function emit(event: EventName, booking: BookingWithRelations) {
  for (const fn of listeners[event]) {
    try {
      await fn(booking);
    } catch (err) {
      safeError("notify");
    }
  }
}

export const notify = {
  newPendingBooking: (b: BookingWithRelations) => emit("onNewPendingBooking", b),
  bookingConfirmed: (b: BookingWithRelations) => emit("onBookingConfirmed", b),
  bookingRejected: (b: BookingWithRelations) => emit("onBookingRejected", b),
  bookingCancelled: (b: BookingWithRelations) => emit("onBookingCancelled", b),
  bookingAutoCancelled: (b: BookingWithRelations) => emit("onBookingAutoCancelled", b),
};

export type { Channel };
