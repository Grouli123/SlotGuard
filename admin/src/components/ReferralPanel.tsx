import { useEffect, useState } from "react";
import { api } from "../api";
import type { Booking } from "../types";

type Access = {
  codeOnly?: boolean;
  accessId?: number;
  code: string | null;
  channel?: "max" | "vk";
  ticket?: string;
  invitationPending: boolean;
  available: number;
  pending: number;
  granted: number;
  used: number;
  invited: number;
  visits: number;
  discount?: string;
};

export function VerifyInvite({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="sg-verify">
      <label>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />{" "}
        Личность клиента, принадлежность номера телефона и диалога проверены.
      </label>
      <small>
        Код для друга выдаётся автоматически после подтверждения записи.
        Галочка открывает личные бонусы и ключ для сайта. Ставьте её только
        после проверки владельца номера и диалога.
      </small>
    </div>
  );
}

export function ReferralPanel({
  clientId,
  booking,
  open = false,
}: {
  clientId: number;
  booking?: Booking;
  open?: boolean;
}) {
  const [view, setView] = useState<Access>();
  const [busy, lock] = useState(false);
  const [note, say] = useState("");
  const [expanded, expand] = useState(open);
  const target = view?.accessId || clientId;
  const verification =
    "Проверены личность клиента, принадлежность номера, всех бонусов и личного диалога? При общем номере или смене владельца отмените действие.";
  async function run(action: string) {
    if (!clientId || busy) return;
    if (
      action !== "inspect" &&
      !window.confirm(
        "Карточка №" +
          target +
          ". " +
          (action === "revoke"
            ? "Отозвать доступ этой карточки и того же диалога, аннулировать разовые ключи?"
            : action === "resend"
              ? "Повторно отправить код в проверенный личный чат по просьбе клиента?"
              : verification),
      )
    )
      return;
    lock(true);
    say("");
    setView(undefined);
    try {
      const r = await api.post<Access>("/admin/privacy/code", {
        clientId: action === "inspect" ? clientId : target,
        action,
        verified: action !== "inspect",
      });
      if (action === "revoke") {
        say("Доступ отозван");
        return;
      }
      if (!r.code) {
        say(
          action === "inspect"
            ? "Нет действующей проверки этой карточки."
            : "Нужна подтверждённая запись или визит.",
        );
        return;
      }
      setView(r);
      if (action === "resend") say("Код отправлен");
    } catch (e) {
      say(e instanceof Error ? e.message : "Не удалось проверить доступ");
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    if (open && booking) void run("inspect");
  }, []);
  useEffect(() => {
    if (!view) return;
    const timer = setTimeout(() => setView(undefined), 120000);
    return () => clearTimeout(timer);
  }, [view]);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      say("Скопировано");
    } catch {
      say("Копирование запрещено браузером. Выделите код вручную.");
    }
  }
  if (!clientId) return null;
  return (
    <section className="sg-access">
      <button
        type="button"
        className="btn-secondary btn-sm"
        aria-expanded={expanded}
        disabled={busy}
        onClick={() => {
          if (!expanded) void run("inspect");
          else {
            setView(undefined);
            say("");
          }
          expand(!expanded);
        }}
      >
        Реферальная программа {expanded ? "−" : "+"}
      </button>
      {expanded && (
        <>
          <div className="sg-access-actions">
            <button disabled={busy} onClick={() => run("inspect")}>
              Показать код и бонусы
            </button>
            <button disabled={busy} onClick={() => run("show")}>
              Подтвердить доступ к бонусам
            </button>
            <button disabled={busy} onClick={() => run("ticket")}>
              Выдать ключ для сайта
            </button>
            <button disabled={busy} onClick={() => run("revoke")}>
              Отозвать доступ
            </button>
          </div>
          {busy && <small>Проверяем…</small>}
          {note && <p role="status">{note}</p>}
          {view?.code && (
            <div className="pd-invite">
              <b>
                Карточка №{target} · {view.code}
              </b>
              {view.codeOnly ? <p>Код закреплён автоматически. Доступ к личным бонусам не подтверждён.</p> : <>
              <p>
                Проверен ·{" "}
                {view.channel
                  ? "привязан " + view.channel.toUpperCase()
                  : "без подтверждённого чата"}
              </p>
              <p>
                Приглашено {view.invited} · посетили {view.visits} · ждут визита{" "}
                {view.pending}
              </p>
              <p>
                Доступно {view.available} · начислено {view.granted} ·
                использовано {view.used}
              </p>
              <p>
                {view.invitationPending
                  ? "Есть приглашение на первый визит"
                  : "Нет ожидающего приглашения"}
              </p>
              <p>
                {booking?.visitDiscount
                  ? "Применено " +
                    (booking.visitDiscount === "first_visit" ? "10%" : "15%")
                  : booking?.discount?.options?.length
                    ? "Доступно " +
                      booking.discount.options
                        .map((x) => x.percent + "%")
                        .join(" или ")
                    : view.discount}
              </p>
              </>}
              <div className="sg-access-actions">
                <button onClick={() => copy(view.code!)}>
                  Скопировать код
                </button>
                <button
                  onClick={() =>
                    copy(
                      "Приглашаю в студию массажа «Ла Ви»! Скидка 15% на первый визит по условиям программы. https://lavie-massage.ru/#invite=" +
                        view.code,
                    )
                  }
                >
                  Копировать приглашение
                </button>
                {view.channel && (
                  <button disabled={busy} onClick={() => run("resend")}>
                    Повторно отправить код
                  </button>
                )}
                <button onClick={() => setView(undefined)}>Скрыть</button>
              </div>
              {view.ticket && (
                <p>
                  Ключ на 10 минут, только для клиента
                  <br />
                  <strong>{view.ticket}</strong>
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
