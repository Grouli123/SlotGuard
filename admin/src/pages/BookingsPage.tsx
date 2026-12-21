import { defaultChoice, type VisitChoice } from "../visitQuote";
import { VisitPrice } from "../components/VisitPrice";
import {ReferralPanel} from "../components/ReferralPanel";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Booking, SlotStatus, courseLabel } from "../types";
import { StatusBadge } from "../components/StatusBadge";
import { DiscountBadges } from "../components/DiscountBadges";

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
  const [visitTarget, setVisitTarget] = useState<Booking | null>(null);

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

  async function openVisit(id: number) {
    setBusyId(id);
    setError(null);
    try {
      // The client may have earned or spent a bonus since this list loaded.
      const rows = await api.get<Booking[]>(`/admin/bookings?id=${id}`);
      const fresh = rows.find(row => row.id === id);
      if (!fresh || fresh.status !== "confirmed" || fresh.visitedAt) {
        await load();
        setError("Запись изменилась. Проверьте её статус.");
        return;
      }
      setBookings(list => list?.map(row => row.id === id ? fresh : row) ?? null);
      setVisitTarget(fresh);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось проверить скидки");
    } finally {
      setBusyId(null);
    }
  }

  async function unmarkVisit(b: Booking) {
    const course = b.courseSubscriptionId ? " Сеанс курса вернётся на курс (курс, купленный на этом визите, удалится)." : "";
    if (!window.confirm(`Снять отметку «Клиент пришёл» у записи №${b.id}? Бонусы «Приведи друга» вернутся как были.${course}`)) return;
    setBusyId(b.id);
    try {
      await api.delete(`/admin/bookings/${b.id}/visit`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось снять отметку");
    } finally {
      setBusyId(null);
    }
  }

  /** Ручное списание (+1) или возврат (−1) сеанса курса — сеанс прошёл без записи в системе. */
  async function adjustCourse(b: Booking, delta: 1 | -1) {
    const course = b.discount?.course;
    if (!course) return;
    const question =
      delta > 0
        ? `Списать вручную ещё один сеанс с курса клиента ${b.client?.name ?? ""}? Сейчас списано ${course.sessionsUsed} из ${course.sessionsTotal}.`
        : `Вернуть вручную списанный сеанс на курс клиента ${b.client?.name ?? ""}?`;
    if (!window.confirm(question)) return;
    setBusyId(b.id);
    try {
      await api.post(`/admin/courses/${course.id}/sessions`, { delta });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось изменить курс");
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
                    <DiscountBadges booking={b} />
                    {(b.status==="confirmed"||b.visitedAt)&&<ReferralPanel key={b.clientId} clientId={b.clientId} booking={b}/>}
                  </td>
                  <td>
                    {b.service?.name}
                    {courseLabel(b) && (
                      <>
                        <br />
                        <span className="muted">🎟 {courseLabel(b)}</span>
                      </>
                    )}
                  </td>
                  <td>{formatDateTime(b.startAt)}</td>
                  <td>
                    <StatusBadge status={b.status} />
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {b.status === "confirmed" && !b.visitedAt && (
                        <button className="btn-primary" disabled={busyId !== null} onClick={() => openVisit(b.id)}>
                          Клиент пришёл
                        </button>
                      )}
                      {b.visitedAt && (
                        <button className="btn-secondary" disabled={busyId === b.id} onClick={() => unmarkVisit(b)}>
                          Снять отметку визита
                        </button>
                      )}
                      {!b.visitedAt && (b.status === "pending_confirmation" || b.status === "confirmed") && (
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
                      {b.discount?.course && (
                        <>
                          <button
                            className="btn-secondary btn-sm"
                            title="Сеанс прошёл без записи в системе"
                            disabled={busyId === b.id || b.discount.course.sessionsLeft <= 0}
                            onClick={() => adjustCourse(b, 1)}
                          >
                            Списать сеанс курса
                          </button>
                          <button
                            className="btn-secondary btn-sm"
                            title="Вернуть ручное списание"
                            disabled={busyId === b.id || b.discount.course.sessionsUsed <= 0}
                            onClick={() => adjustCourse(b, -1)}
                          >
                            Вернуть сеанс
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

      {visitTarget && (
        <VisitModal booking={visitTarget} onClose={() => setVisitTarget(null)} onDone={load} />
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
  const [date, setDate] = useState(() => toISODate(new Date(booking.startAt)));
  const [freeStarts, setFreeStarts] = useState<{ startAt: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFreeStarts(null);
    setError(null);
    api
      .get<{ startAt: string }[]>(`/admin/slots/available?date=${date}&service_id=${booking.serviceId}`)
      .then(setFreeStarts)
      .catch((err) => setError(err instanceof Error ? err.message : "Не удалось загрузить свободное время"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  async function pickStart(startAt: string) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/bookings/${booking.id}/reschedule`, { start_at: startAt });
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

        {freeStarts === null && <p className="muted">Загрузка свободного времени...</p>}
        {freeStarts !== null && freeStarts.length === 0 && <p className="muted">На эту дату свободного времени нет.</p>}
        {freeStarts && freeStarts.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {freeStarts.map((s) => (
              <button
                key={s.startAt}
                className="btn-secondary btn-sm"
                disabled={busy}
                onClick={() => pickStart(s.startAt)}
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

/** «Клиент пришёл»: какую скидку дали (одну — скидки не суммируются) и сколько к оплате. */
function VisitModal({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const options = booking.discount?.options ?? [];
  const course = booking.discount?.courseAvailable ? booking.discount.course : null;
  const [choice, setChoice] = useState<VisitChoice>(() => defaultChoice(booking));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isCourse = booking.courseSessions > 1;
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post(
        `/admin/bookings/${booking.id}/visit`,
        choice === "course" ? { discount: null, use_course: true } : { discount: choice || null }
      );
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось отметить визит");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Клиент пришёл — запись №{booking.id}</h3>
        <p className="muted">
          {booking.client?.name} · {booking.service?.name}
          {isCourse && ` · курс ${booking.courseSessions} сеансов`}
        </p>
        {error && <div className="message message-error">{error}</div>}

        {isCourse ? (
          <p>
            Курс уже со скидкой — другие скидки к нему не применяются. После отметки курс появится у клиента,
            этот визит — первый сеанс из {booking.courseSessions}.
          </p>
        ) : course ? (
          <div className="visit-options">
            <label>
              <input type="radio" name="visit-discount" checked={choice === "course"} onChange={() => setChoice("course")} />
              Сеанс по курсу, к оплате 0 ₽ — будет списано {course.sessionsUsed + 1} из {course.sessionsTotal}, до{" "}
              {new Date(course.validUntil).toLocaleDateString("ru-RU")}
            </label>
            <label>
              <input type="radio" name="visit-discount" checked={choice === ""} onChange={() => setChoice("")} />
              Оплата отдельно, курс не трогать
            </label>
          </div>
        ) : options.length === 0 ? (
          <p className="muted">
            Скидок нет: клиент уже приходил раньше (первый визит засчитан), бонусов за приглашённых друзей у него нет.
          </p>
        ) : (
          <div className="visit-options">
            {options.map((o) => (
              <label key={o.kind}>
                <input type="radio" name="visit-discount" checked={choice === o.kind} onChange={() => setChoice(o.kind)} />
                Скидка {o.percent}% — {o.label}
              </label>
            ))}
            <label>
              <input type="radio" name="visit-discount" checked={choice === ""} onChange={() => setChoice("")} />
              Без скидки
            </label>
          </div>
        )}

        <VisitPrice booking={booking} choice={choice} />

        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn-primary" disabled={busy} onClick={save}>
            Отметить визит
          </button>
          <button className="btn-secondary" onClick={onClose}>
            Отмена
          </button>
        </div>
      </div>
    </div>
  );
}
