import type { Booking, VisitDiscountKind } from "./types";

export type VisitChoice = VisitDiscountKind | "course" | "";

export function defaultChoice(b: Booking): VisitChoice {
  if (b.visitedAt || !["pending_confirmation", "confirmed"].includes(b.status) || b.courseSessions > 1) return "";
  if (b.discount?.courseAvailable) return "course";
  const options = b.discount?.options ?? [];
  // Prefer the first-visit invitation on a tie: the earned bonus can be used later.
  const best = options.reduce<(typeof options)[number] | undefined>(
    (current, o) => !current || o.percent > current.percent ||
      (o.percent === current.percent && o.kind === "referee") ? o : current,
    undefined
  );
  return best?.kind ?? "";
}

export function visitQuote(b: Booking, choice = defaultChoice(b)) {
  const purchase = b.courseSessions > 1;
  const price = purchase ? b.coursePrice : b.service?.price;
  if (price == null || price === "" || !Number.isFinite(Number(price)) || Number(price) < 0) return null;
  const base = Number(price);
  const percent = purchase || b.discount?.courseAvailable ? 0 :
    b.discount?.options.find(o => o.kind === choice)?.percent ?? 0;
  // Same whole-rouble rounding as the original visit dialog.
  const due = choice === "course" && !purchase && b.discount?.courseAvailable
    ? 0 : Math.round(base * (100 - percent) / 100);
  return { base, percent, saving: percent ? base - due : 0, due };
}
