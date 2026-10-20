import { Booking, VISIT_DISCOUNT_LABELS } from "../types";

/**
 * Пометки для мастера по записи: первый визит, пришёл по «Приведи друга», есть бонус за
 * друга, уже отмеченный визит. Правила считает бэкенд (lib/discounts.ts), здесь только показ.
 */
export function DiscountBadges({ booking }: { booking: Booking }) {
  const d = booking.discount;
  const badges: { text: string; tone: "gift" | "friend" | "done" }[] = [];

  if (booking.visitedAt) {
    badges.push({
      text: `✅ Пришёл · ${booking.visitDiscount ? `скидка: ${VISIT_DISCOUNT_LABELS[booking.visitDiscount]}` : "без скидки"}`,
      tone: "done",
    });
  } else if (d) {
    if (d.firstVisit) badges.push({ text: "🎁 Первый визит", tone: "gift" });
    if (d.referredBy) {
      badges.push({
        text: `👥 По приглашению от ${d.referredByName ? `${d.referredByName}, ` : ""}${d.referredBy}`,
        tone: "friend",
      });
    }
    if (d.referrerBonuses > 0) {
      badges.push({ text: `🎉 Бонус за друга: ${d.referrerBonuses} шт.`, tone: "friend" });
    }
  }

  if (!badges.length) return null;
  return (
    <div className="discount-badges">
      {badges.map((b) => (
        <span key={b.text} className={`badge badge-discount badge-discount-${b.tone}`}>
          {b.text}
        </span>
      ))}
    </div>
  );
}
