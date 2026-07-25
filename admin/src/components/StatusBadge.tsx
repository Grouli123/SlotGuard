import { SlotStatus } from "../types";

const LABELS: Record<SlotStatus, string> = {
  free: "Свободно",
  pending_confirmation: "Ожидает подтверждения",
  confirmed: "Подтверждено",
  blocked_manual: "Заблокировано",
  cancelled: "Отменено",
};

export function StatusBadge({ status }: { status: SlotStatus }) {
  return <span className={`badge badge-${status}`}>{LABELS[status]}</span>;
}
