import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Master } from "../types";

function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function GenerateSlotsPage() {
  const [masters, setMasters] = useState<Master[]>([]);
  const [masterId, setMasterId] = useState<number | "">("");
  const [date, setDate] = useState(() => toISODate(new Date(Date.now() + 24 * 60 * 60_000)));
  const [workStart, setWorkStart] = useState("10:00");
  const [workEnd, setWorkEnd] = useState("19:00");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Master[]>("/admin/masters").then((data) => {
      setMasters(data);
      if (data[0]) setMasterId(data[0].id);
    });
  }, []);

  async function submit() {
    if (!masterId || !date) {
      setMessage({ type: "error", text: "Заполните все поля" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api.post<{ created: number }>("/admin/slots/generate", {
        master_id: masterId,
        date,
        work_start: workStart,
        work_end: workEnd,
      });
      setMessage({ type: "success", text: "Окно доступности создано" });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof ApiError ? err.message : "Не удалось создать окно доступности" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1>Доступность на день</h1>
      <p className="muted">
        Открывает день для записи с указанного времени до указанного — без выбора услуги. Клиент сам
        выбирает услугу при записи, а система учитывает её длительность и буферы (переодевание, душ,
        отдых) при расчёте свободного времени. Уже открытый диапазон на это же время не дублируется.
      </p>

      {message && <div className={`message message-${message.type}`} style={{ margin: "12px 0" }}>{message.text}</div>}

      <div className="form-grid">
        <label>
          Мастер
          <select value={masterId} onChange={(e) => setMasterId(Number(e.target.value))}>
            {masters.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Дата
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Начало рабочего дня
          <input type="time" value={workStart} onChange={(e) => setWorkStart(e.target.value)} />
        </label>
        <label>
          Конец рабочего дня
          <input type="time" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} />
        </label>
      </div>

      <button className="btn-primary" style={{ marginTop: 16 }} disabled={busy} onClick={submit}>
        Открыть день
      </button>
    </div>
  );
}
