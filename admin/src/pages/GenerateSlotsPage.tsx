import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Master } from "../types";

const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
type State = {
  today: string;
  zone: string;
  rule: null | {
    nextDate: string;
    pattern: {
      days: number;
      week: number[];
      start: string;
      end: string;
      lunch?: string[];
      exclude?: string[];
    };
  };
  closures: { id: number; startAt: string; endAt: string }[];
};
function addDays(date: string, offset: number) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return "";
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export function GenerateSlotsPage() {
  const [masters, setMasters] = useState<Master[]>([]);
  const [masterId, setMasterId] = useState<number | "">("");
  const [message, setMessage] = useState<{ type: string; text: string } | null>(null);
  useEffect(() => {
    api
      .get<Master[]>("/admin/masters")
      .then((data) => {
        data = data.filter((m) => m.isActive);
        if (!data.length) setMessage({ type: "error", text: "Нет активных мастеров" });
        setMasters(data);
        if (data[0]) setMasterId(data[0].id);
      })
      .catch(() => setMessage({ type: "error", text: "Не удалось загрузить мастеров" }));
  }, []);
  return (
    <div>
      <h1>Управление расписанием</h1>
      {message && <p role="alert">{message.text}</p>}
      <label>
        Мастер{" "}
        <select value={masterId} onChange={(e) => setMasterId(Number(e.target.value))}>
          {masters.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {masterId && <Schedule key={masterId} masterId={masterId} />}
    </div>
  );
}

function Schedule({ masterId }: { masterId: number }) {
  const path = "/admin/schedule/" + masterId;
  const [state, setState] = useState<State>();
  const [auto, setAuto] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [partial, setPartial] = useState(false);
  const [a, setA] = useState("12:00");
  const [b, setB] = useState("13:00");
  const [date, setDate] = useState("");
  const [days, setDays] = useState(1);
  const [week, setWeek] = useState([0, 1, 2, 3, 4, 5, 6]);
  const [workStart, setWorkStart] = useState("10:00");
  const [workEnd, setWorkEnd] = useState("20:00");
  const [lunch, setLunch] = useState(false);
  const [lunchStart, setLunchStart] = useState("14:00");
  const [lunchEnd, setLunchEnd] = useState("15:00");
  const [excludeFrom, setExcludeFrom] = useState("");
  const [excludeTo, setExcludeTo] = useState("");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<State>(path)
      .then((data) => {
        setState(data);
        setDate(addDays(data.today, 1));
        setFrom(data.today);
        setTo(data.today);
      })
      .catch(() =>
        setMessage({ type: "error", text: "Не удалось загрузить расписание. Обновите страницу." }),
      );
  }, [path]);
  const rule = state?.rule?.pattern;
  async function save(action: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      setMessage({ type: "success", text });
      try {
        setState(await api.get<State>(path));
      } catch {
        setMessage({ type: "error", text: text + " Обновите страницу для проверки настроек." });
      }
    } catch (err) {
      setMessage({
        type: "error",
        text: err instanceof ApiError ? err.message : "Проверьте соединение и обновите расписание",
      });
    } finally {
      setBusy(false);
    }
  }
  const dates = date
    ? Array.from({ length: days }, (_, i) => addDays(date, i)).filter(
        (d) =>
          d &&
          week.includes((new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7) &&
          !(excludeFrom && excludeTo && d >= excludeFrom && d <= excludeTo),
      )
    : [];
  async function submit() {
    if (
      !masterId ||
      !date ||
      !state ||
      date < state.today ||
      !dates.length ||
      !workStart ||
      !workEnd ||
      workStart >= workEnd ||
      (lunch && !(workStart < lunchStart && lunchStart < lunchEnd && lunchEnd < workEnd)) ||
      !!excludeFrom !== !!excludeTo ||
      (excludeFrom && excludeTo && excludeFrom > excludeTo)
    ) {
      setMessage({ type: "error", text: "Проверьте даты, рабочие дни и интервалы времени" });
      return;
    }
    if (auto && rule && !confirm("Заменить правило автопродления? Уже открытые окна сохранятся.")) return;
    await save(async () => {
      const result = await api.post<{ created: number; skipped: number }>("/admin/schedule/open", {
        masterId,
        date,
        days,
        week,
        start: workStart,
        end: workEnd,
        lunch: lunch ? [lunchStart, lunchEnd] : undefined,
        exclude: excludeFrom ? [excludeFrom, excludeTo] : undefined,
        auto,
      });
      return (
        "Создано окон: " + result.created + ". Пропущено из-за пересечений или исключений: " + result.skipped
      );
    });
  }
  function format(value: string) {
    return new Date(value).toLocaleString("ru-RU", {
      timeZone: state?.zone,
      dateStyle: "short",
      timeStyle: "short",
    });
  }
  return (
    <div className="schedule">
      {message && (
        <div className={"message message-" + message.type} role="status">
          {message.text}
        </div>
      )}
      {state && (
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
          <p>Часовой пояс сервера — {state.zone}</p>
          {rule && (
            <section>
              <h2>Автопродление включено</h2>
              <p>
                {rule.days} дн. · {weekdays.filter((_, i) => rule.week.includes(i)).join(", ")} · {rule.start}
                –{rule.end}
                {rule.lunch && " · Обед " + rule.lunch.join("–")}
                {rule.exclude && " · Кроме " + rule.exclude.join(" — ")}
              </p>
              <p>Следующая дата обработки — {state.rule?.nextDate}</p>
              <button
                className="btn-secondary"
                onClick={() =>
                  save(async () => {
                    await api.delete(path + "/rule");
                    return "Автопродление отключено. Открытые окна сохранены.";
                  })
                }
              >
                Отключить продление
              </button>
            </section>
          )}
          <h2>Открыть время</h2>
          <p className="muted">
            Существующие окна и записи сохраняются. Интервалы с пересечениями пропускаются.
          </p>
          <div className="form-grid">
            <label>
              Начальная дата
              <input type="date" min={state.today} value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label>
              Период
              <select
                value={days}
                onChange={(e) => {
                  setDays(Number(e.target.value));
                  if (e.target.value === "1") setAuto(false);
                }}
              >
                {[1, 7, 14, 30, 90].map((n) => (
                  <option key={n} value={n}>
                    {n} дн.
                  </option>
                ))}
              </select>
            </label>
            <label>
              Начало работы
              <input type="time" value={workStart} onChange={(e) => setWorkStart(e.target.value)} />
            </label>
            <label>
              Конец работы
              <input type="time" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} />
            </label>
          </div>
          <h2>Рабочие дни</h2>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            {weekdays.map((d, i) => (
              <label key={d}>
                <input
                  type="checkbox"
                  checked={week.includes(i)}
                  onChange={(e) =>
                    setWeek((old) => (e.target.checked ? [...old, i] : old.filter((x) => x !== i)))
                  }
                />{" "}
                {d}
              </label>
            ))}
          </div>
          <h2>Перерыв</h2>
          <label>
            <input type="checkbox" checked={lunch} onChange={(e) => setLunch(e.target.checked)} /> Не
            открывать время обеда
          </label>
          {lunch && (
            <div className="form-grid">
              <label>
                Начало
                <input type="time" value={lunchStart} onChange={(e) => setLunchStart(e.target.value)} />
              </label>
              <label>
                Конец
                <input type="time" value={lunchEnd} onChange={(e) => setLunchEnd(e.target.value)} />
              </label>
            </div>
          )}
          <h2>Отпуск / исключение</h2>
          <p className="muted">
            Не открывать новые окна в выбранные даты включительно. Уже открытое время не закрывается.
          </p>
          <div className="form-grid">
            <label>
              С<input type="date" value={excludeFrom} onChange={(e) => setExcludeFrom(e.target.value)} />
            </label>
            <label>
              По
              <input type="date" value={excludeTo} onChange={(e) => setExcludeTo(e.target.value)} />
            </label>
          </div>
          {days > 1 && (
            <label>
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Ежедневно
              поддерживать горизонт {days} дн. по этому шаблону
            </label>
          )}
          <p>
            Дней по шаблону: {dates.length}.{" "}
            {rule && !auto && "Разовое открытие не изменит действующее правило."}
          </p>
          <button className="btn-primary" disabled={busy || !dates.length || !masterId} onClick={submit}>
            {busy ? "Открываем…" : "Открыть расписание"}
          </button>
          <hr />
          <h2>Закрыть время</h2>
          <p>
            Выходной или отпуск закрывает все дни включительно, в том числе при продлении. При пересечении с
            записью или её буфером изменения не сохранятся.
          </p>
          <label>
            <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} /> Только
            отдельные часы
          </label>
          <div className="form-grid">
            <label>
              {partial ? "Дата" : "С"}
              <input
                type="date"
                min={state.today}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  if (to < e.target.value) setTo(e.target.value);
                }}
              />
            </label>
            {partial ? (
              <>
                <label>
                  С<input type="time" value={a} onChange={(e) => setA(e.target.value)} />
                </label>
                <label>
                  До
                  <input type="time" value={b} onChange={(e) => setB(e.target.value)} />
                </label>
              </>
            ) : (
              <label>
                По
                <input type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} />
              </label>
            )}
          </div>
          <button
            className="btn-danger"
            disabled={!from || from < state.today || (partial ? !a || !b || a >= b : to < from)}
            onClick={() => {
              if (confirm("Закрыть " + from + (partial ? " с " + a + " до " + b : " — " + to) + "?"))
                save(async () => {
                  await api.post("/admin/schedule/close", {
                    masterId,
                    from,
                    to: partial ? from : to,
                    hours: partial ? [a, b] : undefined,
                  });
                  return "Время закрыто";
                });
            }}
          >
            Закрыть время
          </button>
          {state.closures.length > 0 && (
            <>
              <h2>Исключения</h2>
              <p>Конец интервала не включён. После снятия исключения откройте нужные часы вручную.</p>
              {state.closures.map((c) => (
                <p key={c.id}>
                  {format(c.startAt)} — {format(c.endAt)}{" "}
                  <button
                    className="btn-secondary"
                    onClick={() =>
                      save(async () => {
                        await api.delete(path + "/closures/" + c.id);
                        return "Исключение снято. Откройте нужные часы вручную.";
                      })
                    }
                  >
                    Снять
                  </button>
                </p>
              ))}
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
