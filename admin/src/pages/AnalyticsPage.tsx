import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../api";
import { ChannelStats, ServiceStats } from "../types";

type PeriodType = "day" | "week" | "month" | "quarter" | "year";

const PERIOD_LABELS: { value: PeriodType; label: string }[] = [
  { value: "day", label: "День" },
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
  { value: "quarter", label: "Квартал" },
  { value: "year", label: "Год" },
];

const MONTH_NAMES = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfWeekLocal(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = (copy.getDay() + 6) % 7; // 0 = понедельник
  copy.setDate(copy.getDate() - day);
  return copy;
}

function getRange(anchor: Date, type: PeriodType): { from: Date; to: Date } {
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  if (type === "day") {
    const from = new Date(y, m, anchor.getDate());
    return { from, to: new Date(y, m, anchor.getDate() + 1) };
  }
  if (type === "week") {
    const from = startOfWeekLocal(anchor);
    return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7) };
  }
  if (type === "month") {
    return { from: new Date(y, m, 1), to: new Date(y, m + 1, 1) };
  }
  if (type === "quarter") {
    const qStart = Math.floor(m / 3) * 3;
    return { from: new Date(y, qStart, 1), to: new Date(y, qStart + 3, 1) };
  }
  return { from: new Date(y, 0, 1), to: new Date(y + 1, 0, 1) };
}

function shiftAnchor(anchor: Date, type: PeriodType, dir: 1 | -1): Date {
  const y = anchor.getFullYear();
  const m = anchor.getMonth();
  const d = anchor.getDate();
  if (type === "day") return new Date(y, m, d + dir);
  if (type === "week") return new Date(y, m, d + 7 * dir);
  if (type === "month") return new Date(y, m + dir, 1);
  if (type === "quarter") return new Date(y, m + 3 * dir, 1);
  return new Date(y + dir, 0, 1);
}

function getPeriodLabel(anchor: Date, type: PeriodType): string {
  const { from, to } = getRange(anchor, type);
  const toIncl = new Date(to.getTime() - 24 * 60 * 60 * 1000);
  if (type === "day") return from.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  if (type === "week") {
    return `${from.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} – ${toIncl.toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric" })}`;
  }
  if (type === "month") return `${MONTH_NAMES[from.getMonth()]} ${from.getFullYear()}`;
  if (type === "quarter") return `${Math.floor(from.getMonth() / 3) + 1} квартал ${from.getFullYear()}`;
  return `${from.getFullYear()}`;
}

const CHANNEL_LABELS: Record<string, string> = {
  site: "Сайт",
  telegram: "Telegram",
  vk: "VK",
  max: "MAX",
  phone: "Телефон",
};

const PALETTE = ["#2b6cb0", "#c9784f", "#2f855a", "#cba15a", "#805ad5", "#c53030"];

export function AnalyticsPage() {
  const [periodType, setPeriodType] = useState<PeriodType>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [stats, setStats] = useState<ChannelStats[] | null>(null);
  const [serviceStats, setServiceStats] = useState<ServiceStats[] | null>(null);
  const [revenue, setRevenue] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const range = useMemo(() => getRange(anchor, periodType), [anchor, periodType]);
  const from = toISODate(range.from);
  const to = toISODate(range.to);

  async function load() {
    setError(null);
    try {
      const [channelData, serviceData, revenueData] = await Promise.all([
        api.get<ChannelStats[]>(`/admin/analytics?from=${from}&to=${to}`),
        api.get<ServiceStats[]>(`/admin/analytics/services?from=${from}&to=${to}`),
        api.get<{ revenue: number }>(`/admin/analytics/revenue?from=${from}&to=${to}`),
      ]);
      setStats(channelData);
      setServiceStats(serviceData);
      setRevenue(revenueData.revenue);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить аналитику");
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to]);

  const totals = stats?.reduce(
    (acc, s) => ({ total: acc.total + s.total, confirmed: acc.confirmed + s.confirmed }),
    { total: 0, confirmed: 0 }
  );

  const channelPieData = stats?.map((s) => ({ name: CHANNEL_LABELS[s.channel] ?? s.channel, value: s.total })) ?? [];
  const conversionBarData =
    stats?.map((s) => ({ name: CHANNEL_LABELS[s.channel] ?? s.channel, conversion: s.conversionRatePercent })) ?? [];
  const serviceBarData = serviceStats?.map((s) => ({ name: s.serviceName, total: s.total, confirmed: s.confirmed })) ?? [];

  return (
    <div>
      <h1>Аналитика</h1>
      <p className="muted">
        Статистика приёмов за выбранный период (по дате визита) — откуда идут заявки, конверсия, спрос по услугам и выручка.
      </p>

      <div className="calendar-toolbar" style={{ margin: "16px 0" }}>
        {PERIOD_LABELS.map((p) => (
          <button
            key={p.value}
            className={p.value === periodType ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
            onClick={() => setPeriodType(p.value)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="calendar-toolbar" style={{ marginBottom: 16 }}>
        <button className="btn-secondary" onClick={() => setAnchor((a) => shiftAnchor(a, periodType, -1))}>
          ◀ Назад
        </button>
        <strong>{getPeriodLabel(anchor, periodType)}</strong>
        <button className="btn-secondary" onClick={() => setAnchor((a) => shiftAnchor(a, periodType, 1))}>
          Вперёд ▶
        </button>
        <button className="btn-secondary" onClick={() => setAnchor(new Date())}>
          Сегодня
        </button>
      </div>

      {error && <div className="message message-error">{error}</div>}

      <div className="stats-row">
        <div className="stat-tile">
          <span className="stat-label">Выручка</span>
          <span className="stat-value">{revenue !== null ? `${revenue.toLocaleString("ru-RU")} ₽` : "—"}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">Всего заявок</span>
          <span className="stat-value">{totals?.total ?? "—"}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">Подтверждено</span>
          <span className="stat-value">{totals?.confirmed ?? "—"}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">Конверсия</span>
          <span className="stat-value">
            {totals && totals.total > 0 ? Math.round((totals.confirmed / totals.total) * 100) : 0}%
          </span>
        </div>
      </div>

      {stats && stats.length === 0 && <p className="muted">Заявок за этот период не было.</p>}

      {stats && stats.length > 0 && (
        <>
          <div className="charts-grid">
            <div className="card">
              <h3 style={{ marginBottom: 12 }}>Откуда идут заявки</h3>
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie data={channelPieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={90} label>
                    {channelPieData.map((_, i) => (
                      <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>

            <div className="card">
              <h3 style={{ marginBottom: 12 }}>Конверсия по каналам, %</h3>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={conversionBarData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="name" fontSize={12} />
                  <YAxis fontSize={12} unit="%" />
                  <Tooltip />
                  <Bar dataKey="conversion" name="Конверсия" radius={[6, 6, 0, 0]}>
                    {conversionBarData.map((_, i) => (
                      <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <table style={{ marginBottom: 32 }}>
            <thead>
              <tr>
                <th>Канал</th>
                <th>Всего</th>
                <th>Подтверждено</th>
                <th>Ожидает</th>
                <th>Отменено</th>
                <th>Из них авто-отмена</th>
                <th>Конверсия</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s) => (
                <tr key={s.channel}>
                  <td>{CHANNEL_LABELS[s.channel] ?? s.channel}</td>
                  <td>{s.total}</td>
                  <td>{s.confirmed}</td>
                  <td>{s.pending}</td>
                  <td>{s.cancelled}</td>
                  <td>{s.autoCancelled}</td>
                  <td>{s.conversionRatePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {serviceStats && serviceStats.length > 0 && (
        <div className="card">
          <h3 style={{ marginBottom: 12 }}>Спрос по услугам — на что делать акцент</h3>
          <ResponsiveContainer width="100%" height={Math.max(200, serviceBarData.length * 50)}>
            <BarChart data={serviceBarData} layout="vertical" margin={{ left: 24 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" fontSize={12} allowDecimals={false} />
              <YAxis type="category" dataKey="name" width={160} fontSize={12} />
              <Tooltip />
              <Legend />
              <Bar dataKey="total" name="Всего заявок" fill={PALETTE[0]} radius={[0, 6, 6, 0]} />
              <Bar dataKey="confirmed" name="Подтверждено" fill={PALETTE[2]} radius={[0, 6, 6, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
