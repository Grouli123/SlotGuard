import type { Booking } from "../types";
import { defaultChoice, visitQuote, type VisitChoice } from "../visitQuote";

function rub(n: number) {
  return n.toLocaleString("ru-RU") + " ₽";
}

export function VisitPrice({ booking, choice }: { booking: Booking; choice?: VisitChoice }) {
  const selected = choice ?? defaultChoice(booking);
  const preview = choice === undefined;
  if (preview && selected !== "referrer_bonus") return null;
  const q = visitQuote(booking, selected);
  if (!q) return <div className="muted">Уточните стоимость услуги</div>;
  return (
    <div style={{ marginBlock: 8, lineHeight: 1.5 }} aria-live={preview ? undefined : "polite"}>
      {q.percent > 0 && <>
        <div className="muted">Стоимость · {rub(q.base)}</div>
        <div>{selected === "referrer_bonus" ? "Бонус за друга" : "Скидка"} {q.percent}% · −{rub(q.saving)}</div>
      </>}
      <strong>К оплате · {rub(q.due)}</strong>
      {selected === "referrer_bonus" && !preview &&
        <div className="muted">Один бонус спишется при отметке визита.</div>}
    </div>
  );
}
