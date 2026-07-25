import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Service } from "../types";

export function ServicesPage() {
  const [services, setServices] = useState<Service[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Service | "new" | null>(null);

  async function load() {
    setError(null);
    try {
      setServices(await api.get<Service[]>("/admin/services"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить услуги");
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function toggleActive(s: Service) {
    try {
      await api.patch(`/admin/services/${s.id}`, { is_active: !s.isActive });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось изменить статус услуги");
    }
  }

  async function deleteService(s: Service) {
    if (!window.confirm(`Удалить услугу «${s.name}»? Действие необратимо.`)) return;
    try {
      await api.delete(`/admin/services/${s.id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить услугу");
    }
  }

  return (
    <div>
      <h1>Услуги</h1>
      <p className="muted">Название, длительность, цена — то, что видят клиенты при записи.</p>

      {error && <div className="message message-error" style={{ margin: "12px 0" }}>{error}</div>}

      <button className="btn-primary" style={{ margin: "12px 0" }} onClick={() => setEditing("new")}>
        + Добавить услугу
      </button>

      {services === null && <p className="muted">Загрузка...</p>}

      {services && services.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Название</th>
              <th>Длительность</th>
              <th>Цена</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            {services.map((s) => (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td>{s.durationMinutes} мин</td>
                <td>{s.price} ₽</td>
                <td>{s.isActive ? "Активна" : "Скрыта"}</td>
                <td>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button className="btn-secondary btn-sm" onClick={() => setEditing(s)}>
                      Изменить
                    </button>
                    <button className="btn-secondary btn-sm" onClick={() => toggleActive(s)}>
                      {s.isActive ? "Скрыть" : "Показать"}
                    </button>
                    <button className="btn-danger btn-sm" onClick={() => deleteService(s)}>
                      Удалить
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing && (
        <ServiceModal
          service={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onDone={load}
        />
      )}
    </div>
  );
}

function ServiceModal({
  service,
  onClose,
  onDone,
}: {
  service: Service | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(service?.name ?? "");
  const [description, setDescription] = useState(service?.description ?? "");
  const [duration, setDuration] = useState(service?.durationMinutes ?? 60);
  const [price, setPrice] = useState(service ? Number(service.price) : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!name.trim() || duration <= 0 || price < 0) {
      setError("Проверьте название, длительность и цену");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        description: description.trim() || undefined,
        duration_minutes: duration,
        price,
      };
      if (service) {
        await api.patch(`/admin/services/${service.id}`, body);
      } else {
        await api.post("/admin/services", body);
      }
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить услугу");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{service ? `Изменить «${service.name}»` : "Новая услуга"}</h3>
        {error && <div className="message message-error">{error}</div>}
        <label>
          Название
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Описание
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Длительность, мин
          <input type="number" min={5} step={5} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
        </label>
        <label>
          Цена, ₽
          <input type="number" min={0} step={50} value={price} onChange={(e) => setPrice(Number(e.target.value))} />
        </label>
        <button className="btn-primary" disabled={busy} onClick={save}>
          Сохранить
        </button>
        <button className="btn-secondary" onClick={onClose}>
          Отмена
        </button>
      </div>
    </div>
  );
}
