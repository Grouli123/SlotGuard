import {ReferralPanel,VerifyInvite} from "../components/ReferralPanel";
import { DragEvent, MouseEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Booking, Service, TimeSlot } from "../types";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const PX_PER_MIN = 1.4;
const STEP_MINUTES = 5;
// Диапазон дня, когда в этот день вообще нет окон доступности — просто чтобы было что
// показать (пустой фон), реальные окна всегда переопределяют эти границы.
const DEFAULT_DAY_START_MIN = 9 * 60;
const DEFAULT_DAY_END_MIN = 21 * 60;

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

function minutesSinceMidnight(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

function roundToStep(minutes: number): number {
  return Math.round(minutes / STEP_MINUTES) * STEP_MINUTES;
}

type ModalState =
  | { mode: "point"; day: Date; minutes: number; window: TimeSlot }
  | { mode: "manual"; day: Date; minutes: number }
  | { mode: "booking"; booking: Booking }
  | { mode: "blocked"; window: TimeSlot }
  | null;

export function CalendarPage() {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [windows, setWindows] = useState<TimeSlot[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [draggingBookingId, setDraggingBookingId] = useState<number | null>(null);

  async function loadCalendar() {
    setError(null);
    const from = toISODate(weekStart);
    const to = toISODate(new Date(weekStart.getTime() + 7 * 24 * 60 * 60_000));
    try {
      const data = await api.get<{ windows: TimeSlot[]; bookings: Booking[] }>(
        `/admin/calendar?from=${from}&to=${to}`
      );
      setWindows(data.windows);
      setBookings(data.bookings);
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

  function windowsForDay(day: Date): TimeSlot[] {
    const iso = toISODate(day);
    return windows
      .filter((w) => toISODate(new Date(w.startAt)) === iso)
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  function bookingsForDay(day: Date): Booking[] {
    const iso = toISODate(day);
    return bookings
      .filter((b) => toISODate(new Date(b.startAt)) === iso)
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
  }

  function dayRange(day: Date): { startMin: number; endMin: number } {
    const dayWindows = windowsForDay(day);
    if (!dayWindows.length) return { startMin: DEFAULT_DAY_START_MIN, endMin: DEFAULT_DAY_END_MIN };
    const starts = dayWindows.map((w) => minutesSinceMidnight(w.startAt));
    const ends = dayWindows.map((w) => Math.max(minutesSinceMidnight(w.endAt), minutesSinceMidnight(w.endAt) === 0 ? 24 * 60 : minutesSinceMidnight(w.endAt)));
    return { startMin: Math.min(...starts), endMin: Math.max(...ends) };
  }

  function masterIdForDay(day: Date): number | null {
    return windowsForDay(day)[0]?.masterId ?? bookingsForDay(day)[0]?.masterId ?? null;
  }

  function clickToMinutes(e: MouseEvent, rangeStartMin: number): number {
    const rect = e.currentTarget.getBoundingClientRect();
    const offsetY = e.clientY - rect.top;
    return roundToStep(rangeStartMin + offsetY / PX_PER_MIN);
  }

  function onDragStart(e: DragEvent, booking: Booking) {
    setDraggingBookingId(booking.id);
    e.dataTransfer.setData("text/plain", String(booking.id));
  }

  async function onDropOnDay(e: DragEvent, day: Date, rangeStartMin: number) {
    e.preventDefault();
    setDraggingBookingId(null);
    const bookingIdRaw = e.dataTransfer.getData("text/plain");
    const bookingId = Number(bookingIdRaw);
    if (!Number.isInteger(bookingId)) return;

    const minutes = clickToMinutes(e, rangeStartMin);
    const target = new Date(day);
    target.setHours(0, minutes, 0, 0);

    try {
      await api.post(`/admin/bookings/${bookingId}/reschedule`, { start_at: target.toISOString() });
      await loadCalendar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось перенести запись");
    }
  }

  async function unblock(window: TimeSlot) {
    try {
      await api.post(`/admin/slots/${window.id}/unblock`);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось снять блокировку");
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
      <div className="legend">
        <span className="free">Свободно</span><span className="pending">Ожидает</span>
        <span className="confirmed">Подтверждено</span><span className="blocked">Закрыто</span>
      </div>
      <p className="muted">Нажмите на свободное время для записи или блокировки. Для переноса перетащите запись.</p>
      <div className="calendar-grid">
        {days.map((day, i) => {
          const { startMin, endMin } = dayRange(day);
          const totalMin = Math.max(endMin - startMin, 60);
          const dayWindows = windowsForDay(day);
          const dayBookings = bookingsForDay(day);

          return (
            <div key={i} className="calendar-day">
              <div className="calendar-day-header">
                {WEEKDAYS[i]} {day.getDate().toString().padStart(2, "0")}.{(day.getMonth() + 1).toString().padStart(2, "0")}
              </div>

              {dayWindows.length === 0 ? (
                <div className="muted">Нет окон</div>
              ) : (
                <div
                  className="calendar-timeline"
                  style={{ position: "relative", height: totalMin * PX_PER_MIN }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => onDropOnDay(e, day, startMin)}
                >
                  {dayWindows.map((w) => {
                    const top = (minutesSinceMidnight(w.startAt) - startMin) * PX_PER_MIN;
                    const height = Math.max((minutesSinceMidnight(w.endAt) - minutesSinceMidnight(w.startAt)) * PX_PER_MIN, 4);
                    return (
                      <div
                        key={w.id}
                        className={`timeline-window status-${w.status}`}
                        style={{ position: "absolute", top, height, left: 0, right: 0 }}
                        onClick={(e) => {
                          if (w.status === "blocked_manual") {
                            setModal({ mode: "blocked", window: w });
                            return;
                          }
                          const minutes = clickToMinutes(e, startMin);
                          setModal({ mode: "point", day, minutes, window: w });
                        }}
                      >
                        <span className="timeline-window-label">{timeLabel(w.startAt)}–{timeLabel(w.endAt)}</span>
                      </div>
                    );
                  })}

                  {dayBookings.map((b) => {
                    const top = (minutesSinceMidnight(b.startAt) - startMin) * PX_PER_MIN;
                    const height = Math.max((minutesSinceMidnight(b.endAt) - minutesSinceMidnight(b.startAt)) * PX_PER_MIN, 18);
                    return (
                      <div
                        key={b.id}
                        className={`timeline-booking status-${b.status}${draggingBookingId === b.id ? " dragging" : ""}`}
                        style={{ position: "absolute", top, height, left: 4, right: 4 }}
                        draggable
                        onDragStart={(e) => onDragStart(e, b)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setModal({ mode: "booking", booking: b });
                        }}
                      >
                        <div className="slot-time">{timeLabel(b.startAt)}</div>
                        <div className="slot-client">{b.client?.name ?? b.service?.name}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {modal?.mode === "point" && (
        <PointModal
          day={modal.day}
          minutes={modal.minutes}
          onClose={() => setModal(null)}
          onManual={() => setModal({ mode: "manual", day: modal.day, minutes: modal.minutes })}
          onDone={loadCalendar}
          masterId={modal.window.masterId}
        />
      )}
      {modal?.mode === "manual" && (
        <ManualBookingModal
          services={services}
          day={modal.day}
          minutes={modal.minutes}
          masterId={masterIdForDay(modal.day)}
          onClose={() => setModal(null)}
          onDone={loadCalendar}
        />
      )}
      {modal?.mode === "booking" && (
        <BookingModal services={services} booking={modal.booking} onClose={() => setModal(null)} onDone={loadCalendar} />
      )}
      {modal?.mode === "blocked" && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>
              Заблокировано {timeLabel(modal.window.startAt)}–{timeLabel(modal.window.endAt)}
            </h3>
            <button
              className="btn-secondary"
              onClick={() => {
                unblock(modal.window);
                setModal(null);
              }}
            >
              🔓 Разблокировать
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

function PointModal({
  day,
  minutes,
  masterId,
  onClose,
  onManual,
  onDone,
}: {
  day: Date;
  minutes: number;
  masterId: number;
  onClose: () => void;
  onManual: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [durationMin, setDurationMin] = useState(30);

  const start = new Date(day);
  start.setHours(0, minutes, 0, 0);
  const label = start.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

  async function block() {
    setBusy(true);
    setError(null);
    try {
      const end = new Date(start.getTime() + durationMin * 60_000);
      await api.post("/admin/slots/block", {
        master_id: masterId,
        from: start.toISOString(),
        to: end.toISOString(),
      });
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось заблокировать диапазон");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Время {label}</h3>
        {error && <div className="message message-error">{error}</div>}
        <button className="btn-secondary" onClick={onManual}>
          📞 Записать по звонку с {label}
        </button>
        <label>
          Заблокировать на, мин
          <input
            type="number"
            min={5}
            step={5}
            value={durationMin}
            onChange={(e) => setDurationMin(Number(e.target.value))}
          />
        </label>
        <button className="btn-danger" disabled={busy} onClick={block}>
          🚫 Заблокировать (обед/выходной)
        </button>
        <button className="btn-secondary" onClick={onClose}>
          Отмена
        </button>
      </div>
    </div>
  );
}

function ManualBookingModal({
  day,
  minutes,
  masterId,
  services,
  onClose,
  onDone,
}: {
  day: Date;
  minutes: number;
  masterId: number | null;
  services: Service[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [serviceId, setServiceId] = useState<number | "">(services[0]?.id ?? "");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [friend,setFriend]=useState("");
  const [asked,setAsked]=useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = new Date(day);
  start.setHours(0, minutes, 0, 0);
  const label = start.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

  async function submit() {
    if (!serviceId || !name || !phone) {
      setError("Заполните все поля");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if(friend&&!asked)throw new ApiError("Уточните просьбу клиента или уберите код",400);
      const saved=await api.post<{inviteResult?:string}>("/admin/bookings/manual", {
        friend_request:friend?{code:friend,requested:asked}:undefined,
        master_id: masterId ?? undefined,
        service_id: serviceId,
        start_at: start.toISOString(),
        client_name: name,
        client_phone: phone,
      });
      if(friend&&saved.inviteResult!=="accepted")window.alert("Запись создана. Проверьте право на скидку в карточке.");
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось создать запись");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Запись по звонку — {label}</h3>
        {error && <div className="message message-error">{error}</div>}
        <label>
          Услуга
          <select value={serviceId} onChange={(e) => setServiceId(Number(e.target.value))}>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.durationMinutes} мин)
              </option>
            ))}
          </select>
        </label>
        <label>
          Имя клиента
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Телефон
          <input value={phone} onChange={(e) => {setPhone(e.target.value);setAsked(false)}} />
        </label>
        <label>Код друга (необязательно)<input value={friend} maxLength={21} onChange={e=>{setFriend(e.target.value.toUpperCase().trim());setAsked(false)}}/></label>
        {friend&&<label><input type="checkbox" checked={asked} onChange={e=>setAsked(e.target.checked)}/> Клиент сам назвал код и попросил применить скидку. Собственный код не выпускается.</label>}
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

function BookingModal({
  booking,
  services,
  onClose,
  onDone,
}: {
  booking: Booking;
  services: Service[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingService, setEditingService] = useState(false);
  const [serviceId, setServiceId] = useState<number>(booking.serviceId);

  async function saveService() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/bookings/${booking.id}/service`, { service_id: serviceId });
      onDone();
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.code === "SLOT_TAKEN" || err.code === "OUTSIDE_AVAILABILITY"
            ? "Новая услуга не помещается в это время — сначала перенесите запись"
            : err.message
          : "Не удалось изменить услугу"
      );
    } finally {
      setBusy(false);
    }
  }

  const [verified,check]=useState(false);
  const [done,setDone]=useState<Booking>();
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const row=await api.post<Booking>(`/admin/bookings/${booking.id}/confirm`,{verified});
      onDone();
      if(verified)setDone(row);else onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось подтвердить запись");
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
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

  if(done)return <div className="modal-backdrop"><div className="modal">
    <h3>Запись №{done.id} подтверждена</h3>
    <ReferralPanel clientId={done.clientId} booking={done} open/>
    <button className="btn-secondary" onClick={onClose}>Закрыть</button>
  </div></div>;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>
          Запись №{booking.id} — {timeLabel(booking.startAt)}–{timeLabel(booking.endAt)}
        </h3>
        {error && <div className="message message-error">{error}</div>}
        <p className="muted" style={{ margin: 0 }}>
          {booking.client?.name} · <a href={`tel:${booking.client?.phone}`}>{booking.client?.phone}</a>
          <br />
          Статус: {booking.status === "confirmed" ? "подтверждена" : "ожидает подтверждения"}
        </p>

        {booking.status==="pending_confirmation"?<VerifyInvite checked={verified} onChange={check}/>:<ReferralPanel key={booking.clientId} clientId={booking.clientId} booking={booking}/>}
        {!editingService && (
          <p className="muted" style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
            Услуга: <strong>{booking.service?.name}</strong>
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

        {booking.status === "pending_confirmation" && (
          <button className="btn-primary" disabled={busy} onClick={confirm}>
            ✅ Подтвердить
          </button>
        )}
        <button className="btn-danger" disabled={busy} onClick={cancel}>
          ❌ {booking.status === "pending_confirmation" ? "Отклонить" : "Отменить"}
        </button>
        <p className="muted" style={{ fontSize: 12 }}>
          Чтобы перенести запись на другое время — перетащите эту карточку в открытом окне.
        </p>
        <button className="btn-secondary" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </div>
  );
}
