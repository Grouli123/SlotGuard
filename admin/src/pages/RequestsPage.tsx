import {ReferralPanel,VerifyInvite} from "../components/ReferralPanel";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Booking, courseLabel } from "../types";
import { StatusBadge } from "../components/StatusBadge";
import { DiscountBadges } from "../components/DiscountBadges";

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

const CHANNEL_LABELS: Record<string, string> = {
  site: "Сайт",
  telegram: "Telegram",
  vk: "VK",
  max: "MAX",
  phone: "Телефон",
};

export function RequestsPage() {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function load() {
    setError(null);
    try {
      const data = await api.get<Booking[]>("/admin/bookings?status=pending_confirmation");
      setBookings(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить заявки");
    }
  }

  useEffect(() => {
    load();
  }, []);

  const [verified,check]=useState<Record<number,boolean>>({});
  const [last,setLast]=useState<Booking>();
  async function confirm(id: number) {
    setBusyId(id);
    try {
      const row=await api.post<Booking>(`/admin/bookings/${id}/confirm`,{verified:!!verified[id]});
      setLast(verified[id]?row:undefined);
      check(v=>({...v,[id]:false}));
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось подтвердить заявку");
    } finally {
      setBusyId(null);
    }
  }

  async function block(id: number) {
    if (!window.confirm(`Отклонить заявку №${id} и заблокировать телефон и аккаунт мессенджера? С них больше нельзя будет записаться онлайн.`)) return;
    setBusyId(id);
    try {
      await api.post(`/admin/bookings/${id}/block`, {});
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось заблокировать");
    } finally {
      setBusyId(null);
    }
  }

  async function reject(id: number) {
    const reason = window.prompt("Причина отклонения (необязательно):") ?? undefined;
    setBusyId(id);
    try {
      await api.post(`/admin/bookings/${id}/reject`, { reason });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось отклонить заявку");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <h1>Заявки, ожидающие подтверждения</h1>
      <p className="muted">Новая запись клиента блокирует слот сразу — позвоните и подтвердите или отклоните.</p>

      {error && <div className="message message-error" style={{ marginBottom: 16 }}>{error}</div>}

      {last&&<div className="card">Запись №{last.id} подтверждена
        <ReferralPanel key={last.id} clientId={last.clientId} booking={last} open/>
        <button className="btn-secondary" onClick={()=>setLast(undefined)}>Закрыть</button>
      </div>}
      {bookings === null && <p className="muted">Загрузка...</p>}
      {bookings !== null && bookings.length === 0 && <p className="muted">Заявок нет.</p>}

      {bookings?.map((b) => (
        <div className="card" key={b.id}>
          <div className="card-row">
            <div>
              <div>
                <strong>№{b.id}</strong> · {CHANNEL_LABELS[b.channel] ?? b.channel} · <StatusBadge status={b.status} />
              </div>
              <div className="muted">
                {b.client?.name} ·{" "}
                <a href={`tel:${b.client?.phone}`}>{b.client?.phone}</a>
              </div>
              <div className="muted">
                {b.service?.name} · {formatDateTime(b.startAt)}
              </div>
              {courseLabel(b) && (
                <div>
                  <strong>🎟 {courseLabel(b)}</strong> — это первый сеанс, остальные согласуйте с клиентом
                </div>
              )}
              <DiscountBadges booking={b} />
              <VerifyInvite checked={!!verified[b.id]} onChange={value=>check(old=>({...old,[b.id]:value}))}/>
              {b.expiresAt && (
                <div className="muted">Авто-отмена, если не подтвердить до {formatDateTime(b.expiresAt)}</div>
              )}
            </div>
            <div className="card-actions">
              <button className="btn-primary" disabled={busyId === b.id} onClick={() => confirm(b.id)}>
                Подтвердить
              </button>
              <button className="btn-danger" disabled={busyId === b.id} onClick={() => reject(b.id)}>
                Отклонить
              </button>
              <button className="btn-secondary" disabled={busyId === b.id} onClick={() => block(b.id)} title="Ложная заявка или спам">
                Отклонить и заблокировать
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
