import { VisitPrice } from "./VisitPrice";
import { Booking, VISIT_DISCOUNT_LABELS, courseBalanceLabel } from "../types";

/**
 * Пометки для мастера по записи: первый визит, пришёл по «Приведи друга», есть бонус за
 * друга, уже отмеченный визит, остаток курса. Правила считает бэкенд (lib/discounts.ts,
 * lib/courses.ts), здесь только показ.
 */
export function DiscountBadges({ booking }: { booking: Booking }) {
  const d = booking.discount;
  const badges: { text: string; tone: "gift" | "friend" | "done" | "course" }[] = [];

  if (booking.visitedAt) {
    const paid = booking.visitDiscount
      ? `скидка: ${VISIT_DISCOUNT_LABELS[booking.visitDiscount]}`
      : booking.courseSubscriptionId
        ? booking.courseSessions > 1
          ? "куплен курс"
          : "сеанс по курсу"
        : "без скидки";
    badges.push({ text: `✅ Пришёл · ${paid}`, tone: "done" });
  } else if (d) {
    if (d.firstVisit && !d.hasReferral) badges.push({ text: "🎁 Первый визит", tone: "gift" });
    if (d.hasReferral) {
      badges.push({
        text: "👥 По приглашению · 15%",
        tone: "friend",
      });
    }
    if (d.referrerBonuses > 0) {
      badges.push({ text: `🎉 Бонус за друга: ${d.referrerBonuses} шт.`, tone: "friend" });
    }
  }

  if (d?.course) badges.push({ text: courseBalanceLabel(d.course), tone: "course" });

  if (!badges.length) return <VisitPrice booking={booking} />;
  return (
    <>
    <div className="discount-badges">
      {badges.map((b) => (
        <span key={b.text} className={`badge badge-discount badge-discount-${b.tone}`}>
          {b.text}
        </span>
      ))}
    </div>
    <VisitPrice booking={booking} />
    </>
  );
}
