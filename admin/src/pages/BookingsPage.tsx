import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Booking, SlotStatus, TimeSlot } from "../types";
import { StatusBadge } from "../components/StatusBadge";

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const CHANNEL_LABELS: Record<string, string> = {
  site: "Сайт",
  telegram: "Telegram",
  vk: "VK",
  max: "MAX",
  phone: "Телефон",
};

const STATUS_FILTERS: { value: SlotStatus | ""; label: string }[] = [
  { value: "", label: "Все статусы" },
  { value: "pending_confirmation", label: "Ожидает подтверждения" },
  { value: "confirmed", label: "Подтверждена" },
  { value: "cancelled", label: "Отменена" },
];

export function BookingsPage() {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<SlotStatus | "">("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<Booking | null>(null);

  async function load() {
    setError(null);
    try {
      const data = await api.get<Booking[]>(`/admin/bookings${statusFilter ? `?status=${statusFilter}` : ""}`);
      setBookings(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить записи");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  async function cancelBooking(b: Booking) {
    const reason = window.prompt("Причина отмены (необязательно):") ?? undefined;
    setBusyId(b.id);
    try {
      await api.post(`/admin/bookings/${b.id}/cancel`, { reason });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось отменить запись");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteBooking(b: Booking) {
    if (!window.confirm(`Удалить запись №${b.id} без возможности восстановления?`)) return;
    setBusyId(b.id);
    try {
      await api.delete(`/admin/bookings/${b.id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить запись");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <h1>Все записи</h1>
      <p className="muted">Полный список записей — отмена, перенос на другое время, удаление тестовых данных.</p>

      <div className="form-grid" style={{ margin: "16px 0", maxWidth: 260 }}>
        <label>
          Статус
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as SlotStatus | "")}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && <div className="message message-error" style={{ marginBottom: 16 }}>{error}</div>}
      {bookings === null && <p className="muted">Загрузка...</p>}
      {bookings !== null && bookings.length === 0 && <p className="muted">Записей нет.</p>}

      {bookings && bookings.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>№</th>
                <th>Канал</th>
                <th>Клиент</th>
                <th>Услуга</th>
                <th>Время</th>
                <th>Статус</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((b) => (
                <tr key={b.id}>
                  <td>{b.id}</td>
                  <td>{CHANNEL_LABELS[b.channel] ?? b.channel}</td>
                  <td>
                    {b.client?.name}
                    <br />
                    <span className="muted">{b.client?.phone}</span>
                  </td>
                  <td>{b.service?.name}</td>
                  <td>{b.slot && formatDateTime(b.slot.startAt)}</td>
                  <td>
                    <StatusBadge status={b.status} />
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {(b.status === "pending_confirmation" || b.status === "confirmed") && (
                        <>
                          <button
                            className="btn-secondary"
                            disabled={busyId === b.id}
                            onClick={() => setRescheduleTarget(b)}
                          >
                            Перенести
                          </button>
                          <button className="btn-danger" disabled={busyId === b.id} onClick={() => cancelBooking(b)}>
                            Отменить
                          </button>
                        </>
                      )}
                      <button className="btn-secondary" disabled={busyId === b.id} onClick={() => deleteBooking(b)}>
                        Удалить
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rescheduleTarget && (
        <RescheduleModal
          booking={rescheduleTarget}
          onClose={() => setRescheduleTarget(null)}
          onDone={load}
        />
      )}
    </div>
  );
}

function RescheduleModal({
  booking,
  onClose,
  onDone,
}: {
  booking: Booking;
  onClose: () => void;
  onDone: () => void;
}) {
  const [date, setDate] = useState(() =>
    booking.slot ? toISODate(new Date(booking.slot.startAt)) : toISODate(new Date())
  );
  const [freeSlots, setFreeSlots] = useState<TimeSlot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFreeSlots(null);
    setError(null);
    const to = toISODate(new Date(new Date(`${date}T00:00:00`).getTime() + 24 * 60 * 60_000));
    api
      .get<TimeSlot[]>(`/admin/calendar?from=${date}&to=${to}`)
      .then((slots) => setFreeSlots(slots.filter((s) => s.status === "free")))
      .catch((err) => setError(err instanceof Error ? err.message : "Не удалось загрузить слоты"));
  }, [date]);

  async function pickSlot(slotId: number) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/bookings/${booking.id}/reschedule`, { slot_id: slotId });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось перенести запись");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Перенести запись №{booking.id}</h3>
        {error && <div className="message message-error">{error}</div>}
        <label>
          Дата
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>

        {freeSlots === null && <p className="muted">Загрузка свободных слотов...</p>}
        {freeSlots !== null && freeSlots.length === 0 && <p className="muted">На эту дату свободных слотов нет.</p>}
        {freeSlots && freeSlots.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {freeSlots.map((s) => (
              <button
                key={s.id}
                className="btn-secondary btn-sm"
                disabled={busy}
                onClick={() => pickSlot(s.id)}
              >
                {new Date(s.startAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
              </button>
            ))}
          </div>
        )}

        <button className="btn-secondary" onClick={onClose}>
          Отмена
        </button>
      </div>
    </div>
  );
}
