export type SlotStatus = "free" | "pending_confirmation" | "confirmed" | "blocked_manual" | "cancelled";
export type Channel = "site" | "telegram" | "vk" | "max" | "phone";

export interface Service {
  id: number;
  name: string;
  description?: string | null;
  durationMinutes: number;
  price: string;
  isActive: boolean;
}

export interface Master {
  id: number;
  name: string;
}

export interface Client {
  id: number;
  name: string;
  phone: string;
}

export interface TimeSlot {
  id: number;
  masterId: number;
  master?: Master;
  startAt: string;
  endAt: string;
  status: SlotStatus;
  serviceId: number | null;
  service?: Service | null;
  booking?: Booking | null;
}

export interface Booking {
  id: number;
  slotId: number;
  slot?: TimeSlot;
  clientId: number;
  client?: Client;
  serviceId: number;
  service?: Service;
  channel: Channel;
  status: SlotStatus;
  createdAt: string;
  confirmedAt: string | null;
  cancelReason: string | null;
  expiresAt: string | null;
}

export interface ChannelStats {
  channel: string;
  total: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  autoCancelled: number;
  conversionRatePercent: number;
}

export interface ServiceStats {
  serviceId: number;
  serviceName: string;
  total: number;
  confirmed: number;
}
