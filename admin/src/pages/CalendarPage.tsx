import { DragEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Service, TimeSlot } from "../types";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

// Локальные компоненты даты — НЕ toISOString(), которая конвертирует в UTC и может
// сместить дату на день назад/вперёд в зависимости от часового пояса браузера.
function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfWeek(d: Date): Date {
  const copy = new Date(d);
  const day = (copy.getDay() + 6) % 7; // 0 = понедельник
  copy.setDate(copy.getDate() - day);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

type ModalState =
  | { mode: "block"; slot: TimeSlot }
  | { mode: "manual"; slot: TimeSlot }
  | { mode: "booking"; slot: TimeSlot }
  | { mode: "blocked"; slot: TimeSlot }
  | null;

export function CalendarPage() {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [slots, setSlots] = useState<TimeSlot[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [dragOverSlotId, setDragOverSlotId] = useState<number | null>(null);

  async function loadCalendar() {
    setError(null);
    const from = toISODate(weekStart);
    const to = toISODate(new Date(weekStart.getTime() + 7 * 24 * 60 * 60_000));
    try {
      const data = await api.get<TimeSlot[]>(`/admin/calendar?from=${from}&to=${to}`);
      setSlots(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить календарь");
    }
  }

  useEffect(() => {
    loadCalendar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);

  useEffect(() => {
    api
      .get<Service[]>("/admin/services")
      .then(setServices)
      .catch((err) => setError(err instanceof Error ? err.message : "Не удалось загрузить услуги"));
  }, []);

  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getTime() + i * 24 * 60 * 60_000));

  function slotsForDay(day: Date): TimeSlot[] {
    const iso = toISODate(day);
    return slots
      .filter((s) => toISODate(new Date(s.startAt)) === iso)
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  function onDragStart(e: DragEvent, slot: TimeSlot) {
    if (!slot.booking) return;
    e.dataTransfer.setData("text/plain", String(slot.booking.id));
  }

  async function onDrop(e: DragEvent, targetSlot: TimeSlot) {
    e.preventDefault();
    setDragOverSlotId(null);
    if (targetSlot.status !== "free") return;
    const bookingId = e.dataTransfer.getData("text/plain");
    if (!bookingId) return;
    try {
      await api.post(`/admin/bookings/${bookingId}/reschedule`, { slot_id: targetSlot.id });
      await loadCalendar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось перенести запись");
    }
  }

  async function unblock(slot: TimeSlot) {
    try {
      await api.post(`/admin/slots/${slot.id}/unblock`);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось снять блокировку");
    }
  }

  async function deleteSlot(slot: TimeSlot) {
    if (!window.confirm(`Удалить слот ${timeLabel(slot.startAt)}? Действие необратимо.`)) return;
    try {
      await api.delete(`/admin/slots/${slot.id}`);
      setModal(null);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить слот");
    }
  }

  return (
    <div>
      <h1>Календарь</h1>
      <div className="calendar-toolbar">
        <button className="btn-secondary" onClick={() => setWeekStart((d) => new Date(d.getTime() - 7 * 24 * 60 * 60_000))}>
          ← Неделя назад
        </button>
        <strong>
          {toISODate(weekStart)} — {toISODate(days[6])}
        </strong>
        <button className="btn-secondary" onClick={() => setWeekStart((d) => new Date(d.getTime() + 7 * 24 * 60 * 60_000))}>
          Неделя вперёд →
        </button>
      </div>

      {error && <div className="message message-error" style={{ marginBottom: 16 }}>{error}</div>}
      <p className="muted" style={{ marginBottom: 12 }}>
        Перетащите запись (жёлтая/зелёная карточка) на свободный слот, чтобы перенести время. Клик по свободному
        слоту — заблокировать, записать по звонку или удалить. Клик по заблокированному — разблокировать или удалить.
      </p>

      <div className="calendar-grid">
        {days.map((day, i) => (
          <div key={i} className="calendar-day">
            <div className="calendar-day-header">
              {WEEKDAYS[i]} {day.getDate().toString().padStart(2, "0")}.{(day.getMonth() + 1).toString().padStart(2, "0")}
            </div>
            {slotsForDay(day).map((slot) => (
              <div
                key={slot.id}
                className={`slot-cell status-${slot.status}${dragOverSlotId === slot.id ? " drag-over" : ""}`}
                draggable={!!slot.booking}
                onDragStart={(e) => onDragStart(e, slot)}
                onDragOver={(e) => {
                  if (slot.status === "free") {
                    e.preventDefault();
                    setDragOverSlotId(slot.id);
                  }
                }}
                onDragLeave={() => setDragOverSlotId((id) => (id === slot.id ? null : id))}
                onDrop={(e) => onDrop(e, slot)}
                onClick={() => {
                  if (slot.status === "free") setModal({ mode: "block", slot });
                  else if (slot.status === "blocked_manual") setModal({ mode: "blocked", slot });
                  else if (slot.status === "confirmed" || slot.status === "pending_confirmation") {
                    setModal({ mode: "booking", slot });
                  }
                }}
              >
                <div className="slot-time">{timeLabel(slot.startAt)}</div>
                {slot.booking?.client && <div className="slot-client">{slot.booking.client.name}</div>}
                {slot.service && !slot.booking && <div className="slot-client">{slot.service.name}</div>}
              </div>
            ))}
            {slotsForDay(day).length === 0 && <div className="muted">Нет слотов</div>}
          </div>
        ))}
      </div>

      {modal?.mode === "block" && (
        <BlockModal
          slot={modal.slot}
          onClose={() => setModal(null)}
          onManual={() => setModal({ mode: "manual", slot: modal.slot })}
          onDone={loadCalendar}
          onDelete={() => deleteSlot(modal.slot)}
        />
      )}
      {modal?.mode === "manual" && (
        <ManualBookingModal services={services} slot={modal.slot} onClose={() => setModal(null)} onDone={loadCalendar} />
      )}
      {modal?.mode === "booking" && (
        <BookingModal services={services} slot={modal.slot} onClose={() => setModal(null)} onDone={loadCalendar} />
      )}
      {modal?.mode === "blocked" && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Заблокированный слот {timeLabel(modal.slot.startAt)}</h3>
            <button
              className="btn-secondary"
              onClick={() => {
                unblock(modal.slot);
                setModal(null);
              }}
            >
              🔓 Разблокировать
            </button>
            <button className="btn-danger" onClick={() => deleteSlot(modal.slot)}>
              🗑 Удалить слот
            </button>
            <button className="btn-secondary" onClick={() => setModal(null)}>
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function BookingModal({
  slot,
  services,
  onClose,
  onDone,
}: {
  slot: TimeSlot;
  services: Service[];
  onClose: () => void;
  onDone: () => void;
}) {
  const booking = slot.booking;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingService, setEditingService] = useState(false);
  const [serviceId, setServiceId] = useState<number>(booking?.serviceId ?? slot.serviceId ?? 0);

  async function saveService() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/bookings/${booking.id}/service`, { service_id: serviceId });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось изменить услугу");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!booking) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/bookings/${booking.id}/confirm`);
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось подтвердить запись");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!booking) return;
    const reason = window.prompt("Причина отмены (необязательно):") ?? undefined;
    setBusy(true);
    setError(null);
    try {
      const endpoint = booking.status === "pending_confirmation" ? "reject" : "cancel";
      await api.post(`/admin/bookings/${booking.id}/${endpoint}`, { reason });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось отменить запись");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Запись №{booking?.id} — {timeLabel(slot.startAt)}</h3>
        {error && <div className="message message-error">{error}</div>}
        {booking && (
          <p className="muted" style={{ margin: 0 }}>
            {booking.client?.name} · <a href={`tel:${booking.client?.phone}`}>{booking.client?.phone}</a>
            <br />
            Статус: {booking.status === "confirmed" ? "подтверждена" : "ожидает подтверждения"}
          </p>
        )}

        {!editingService && (
          <p className="muted" style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
            Услуга: <strong>{slot.service?.name}</strong>
            <button className="btn-secondary btn-sm" onClick={() => setEditingService(true)}>
              Изменить
            </button>
          </p>
        )}
        {editingService && (
          <label>
            Услуга
            <select value={serviceId} onChange={(e) => setServiceId(Number(e.target.value))}>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {editingService && (
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-primary" disabled={busy} onClick={saveService}>
              Сохранить
            </button>
            <button className="btn-secondary" onClick={() => setEditingService(false)}>
              Отмена
            </button>
          </div>
        )}

        {booking?.status === "pending_confirmation" && (
          <button className="btn-primary" disabled={busy} onClick={confirm}>
            ✅ Подтвердить
          </button>
        )}
        <button className="btn-danger" disabled={busy} onClick={cancel}>
          ❌ {booking?.status === "pending_confirmation" ? "Отклонить" : "Отменить"}
        </button>
        <p className="muted" style={{ fontSize: 12 }}>
          Чтобы перенести запись на другое время — перетащите эту карточку на свободный слот.
        </p>
        <button className="btn-secondary" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </div>
  );
}

function BlockModal({
  slot,
  onClose,
  onManual,
  onDone,
  onDelete,
}: {
  slot: TimeSlot;
  onClose: () => void;
  onManual: () => void;
  onDone: () => void;
  onDelete: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function block() {
    setBusy(true);
    setError(null);
    try {
      await api.post("/admin/slots/block", { slot_id: slot.id });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось заблокировать слот");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Слот {timeLabel(slot.startAt)}</h3>
        {error && <div className="message message-error">{error}</div>}
        <button className="btn-secondary" onClick={onManual}>
          📞 Записать по звонку
        </button>
        <button className="btn-danger" disabled={busy} onClick={block}>
          🚫 Заблокировать (обед/выходной)
        </button>
        <button className="btn-danger" disabled={busy} onClick={onDelete}>
          🗑 Удалить слот
        </button>
        <button className="btn-secondary" onClick={onClose}>
          Отмена
        </button>
      </div>
    </div>
  );
}

function ManualBookingModal({
  slot,
  services,
  onClose,
  onDone,
}: {
  slot: TimeSlot;
  services: Service[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [serviceId, setServiceId] = useState<number | "">(services[0]?.id ?? "");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!serviceId || !name || !phone) {
      setError("Заполните все поля");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post("/admin/bookings/manual", {
        slot_id: slot.id,
        service_id: serviceId,
        client_name: name,
        client_phone: phone,
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать запись");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Запись по звонку — {timeLabel(slot.startAt)}</h3>
        {error && <div className="message message-error">{error}</div>}
        <label>
          Услуга
          <select value={serviceId} onChange={(e) => setServiceId(Number(e.target.value))}>
            {services.length === 0 && <option value="">Список услуг недоступен, введите ID вручную ниже</option>}
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {services.length === 0 && (
          <label>
            ID услуги
            <input type="number" value={serviceId} onChange={(e) => setServiceId(Number(e.target.value))} />
          </label>
        )}
        <label>
          Имя клиента
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Телефон
          <input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <button className="btn-primary" disabled={busy} onClick={submit}>
          Записать
        </button>
        <button className="btn-secondary" onClick={onClose}>
          Отмена
        </button>
      </div>
    </div>
  );
}
