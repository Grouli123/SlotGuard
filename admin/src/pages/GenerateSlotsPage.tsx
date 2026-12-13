import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { Master } from "../types";

const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
function dateAt(offset: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(d);
}
function addDays(date: string, offset: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export function GenerateSlotsPage() {
  const [masters, setMasters] = useState<Master[]>([]);
  const [masterId, setMasterId] = useState<number | "">("");
  const [date, setDate] = useState(() => dateAt(1));
  const [days, setDays] = useState(1);
  const [week, setWeek] = useState([0,1,2,3,4,5,6]);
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
    api.get<Master[]>("/admin/masters").then(data => {
      setMasters(data);
      if (data[0]) setMasterId(data[0].id);
    }).catch(() => setMessage({type:"error",text:"Не удалось загрузить мастеров"}));
  }, []);
  const dates = date ? Array.from({length: days}, (_,i) => addDays(date,i)).filter(d =>
    week.includes((new Date(d+"T12:00:00Z").getUTCDay()+6)%7) &&
    !(excludeFrom && excludeTo && d >= excludeFrom && d <= excludeTo)
  ) : [];
  async function submit() {
    if (!masterId || !date || date < dateAt(0) || !dates.length || !workStart || !workEnd || workStart >= workEnd ||
      (lunch && !(workStart < lunchStart && lunchStart < lunchEnd && lunchEnd < workEnd)) ||
      (!!excludeFrom !== !!excludeTo) || (excludeFrom && excludeTo && excludeFrom > excludeTo)) {
      setMessage({type:"error",text:"Проверьте даты, рабочие дни и интервалы времени"});
      return;
    }
    const ranges = lunch ? [[workStart,lunchStart],[lunchEnd,workEnd]] : [[workStart,workEnd]];
    setBusy(true);
    setMessage(null);
    let created = 0;
    let skipped = 0;
    try {
      for (const d of dates) {
        for (const [start,end] of ranges) {
          try {
            await api.post("/admin/slots/generate",{master_id:masterId,date:d,work_start:start,work_end:end});
            created++;
          } catch (err) {
            if (err instanceof ApiError && err.code === "WINDOW_OVERLAP") skipped++;
            else throw err;
          }
        }
        setMessage({type:"success",text:"Создано окон: "+created+". Пересечения пропущены: "+skipped});
      }
    } catch (err) {
      setMessage({type:"error",text:"Остановлено. Создано окон: "+created+", пропущено: "+skipped+". "+(err instanceof ApiError ? err.message : "Ошибка запроса")});
    } finally { setBusy(false); }
  }
  return <div>
    <h1>Управление расписанием</h1>
    <p className="muted">Открытие новых окон. Существующие окна и записи не изменяются. Для закрытия уже открытого времени используйте календарь.</p>
    {message && <div className={"message message-"+message.type} role="status">{message.text}</div>}
    <fieldset disabled={busy} style={{border:0,padding:0,margin:0}}>
      <div className="form-grid">
        <label>Мастер<select value={masterId} onChange={e=>setMasterId(Number(e.target.value))}>{masters.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label>Начальная дата<input type="date" min={dateAt(0)} value={date} onChange={e=>setDate(e.target.value)}/></label>
        <label>Период<select value={days} onChange={e=>setDays(Number(e.target.value))}>{[1,7,14,30,90].map(n=><option key={n} value={n}>{n} дн.</option>)}</select></label>
        <label>Начало работы<input type="time" value={workStart} onChange={e=>setWorkStart(e.target.value)}/></label>
        <label>Конец работы<input type="time" value={workEnd} onChange={e=>setWorkEnd(e.target.value)}/></label>
      </div>
      <h2>Рабочие дни</h2>
      <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>{weekdays.map((d,i)=><label key={d}><input type="checkbox" checked={week.includes(i)} onChange={e=>setWeek(old=>e.target.checked?[...old,i]:old.filter(x=>x!==i))}/> {d}</label>)}</div>
      <h2>Перерыв</h2>
      <label><input type="checkbox" checked={lunch} onChange={e=>setLunch(e.target.checked)}/> Не открывать время обеда</label>
      {lunch && <div className="form-grid"><label>Начало<input type="time" value={lunchStart} onChange={e=>setLunchStart(e.target.value)}/></label><label>Конец<input type="time" value={lunchEnd} onChange={e=>setLunchEnd(e.target.value)}/></label></div>}
      <h2>Отпуск / исключение</h2>
      <p className="muted">Не открывать новые окна в выбранные даты включительно. Уже открытое время не закрывается.</p>
      <div className="form-grid"><label>С<input type="date" value={excludeFrom} onChange={e=>setExcludeFrom(e.target.value)}/></label><label>По<input type="date" value={excludeTo} onChange={e=>setExcludeTo(e.target.value)}/></label></div>
      <p>Дней к открытию: {dates.length}. Часовой пояс определяется сервером.</p>
      <button className="btn-primary" disabled={busy || !dates.length || !masterId} onClick={submit}>{busy?"Открываем…":"Открыть расписание"}</button>
    </fieldset>
  </div>;
}
