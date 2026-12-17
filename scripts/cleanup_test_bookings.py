"""Owner-only, explicit ID list. Never invoked by deployment or the application."""
import argparse
import re
import subprocess
import sys


def parse_ids(value):
    if not re.fullmatch(r"[1-9][0-9]{0,9}(,[1-9][0-9]{0,9}){0,49}", value):
        raise ValueError()
    ids = sorted(map(int, value.split(",")))
    if len(set(ids)) != len(ids) or ids[-1] > 2147483647:
        raise ValueError()
    return ",".join(map(str, ids))


def statement(ids, fingerprint=None):
    ids = parse_ids(ids)
    write = fingerprint is not None
    if write and not re.fullmatch("[0-9a-f]{32}", fingerprint):
        raise ValueError()
    # Use only internal row versions and IDs to detect changes after review.
    start = """BEGIN;
SET LOCAL lock_timeout='2s';
LOCK TABLE public.bookings, public.notifications_log, public.course_subscriptions,
 public.referrals IN SHARE ROW EXCLUSIVE MODE;""" if write else "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
    query = f"""
{start}
SET LOCAL search_path=pg_catalog,public;
SET LOCAL statement_timeout='10s';
DO $guard$
DECLARE ids int[] := ARRAY[{ids}];
BEGIN
 IF (SELECT count(*) FROM bookings WHERE id=ANY(ids))<>cardinality(ids)
 OR EXISTS (SELECT FROM bookings WHERE id=ANY(ids) AND
   (visited_at IS NOT NULL OR visit_discount IS NOT NULL OR course_subscription_id IS NOT NULL
    OR course_sessions<>1 OR course_price IS NOT NULL OR status NOT IN ('confirmed','pending_confirmation','cancelled')))
 OR EXISTS (SELECT FROM course_subscriptions WHERE source_booking_id=ANY(ids))
 OR EXISTS (SELECT FROM referrals WHERE granted_by_booking_id=ANY(ids) OR bonus_used_booking_id=ANY(ids))
 OR EXISTS (SELECT FROM pg_constraint WHERE contype='f'
   AND confrelid IN ('public.bookings'::regclass,'public.notifications_log'::regclass)
   AND NOT (conrelid='public.notifications_log'::regclass AND conname='notifications_log_booking_id_fkey'
            AND confrelid='public.bookings'::regclass AND convalidated))
 OR EXISTS (SELECT FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'D'
   AND tgrelid IN ('public.bookings'::regclass,'public.notifications_log'::regclass))
 THEN RAISE EXCEPTION 'Unsupported selection'; END IF;
END $guard$;
"""
    signature = f"""SELECT md5(string_agg(v,',' ORDER BY v)) FROM (
 SELECT 'b'||id||':'||xmin::text AS v FROM bookings WHERE id IN ({ids})
 UNION ALL SELECT 'n'||id||':'||xmin::text FROM notifications_log WHERE booking_id IN ({ids})
) versions"""
    if not write:
        return query + f"""
SELECT ({signature}),count(*),count(*) FILTER(WHERE status IN ('pending_confirmation','confirmed')),
  (SELECT count(*) FROM notifications_log WHERE booking_id IN ({ids})) FROM bookings WHERE id IN ({ids});
ROLLBACK;
"""
    return query + f"""
DO $apply$
DECLARE affected int;
BEGIN
 IF ({signature}) IS DISTINCT FROM '{fingerprint}' THEN RAISE EXCEPTION 'Selection changed'; END IF;
 DELETE FROM notifications_log WHERE booking_id IN ({ids});
 DELETE FROM bookings WHERE id IN ({ids});
 GET DIAGNOSTICS affected = ROW_COUNT;
 IF affected <> {len(ids.split(','))} THEN RAISE EXCEPTION 'Row count changed'; END IF;
END $apply$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
"""


def execute(command, query):
    return subprocess.run(command, input=query, text=True, capture_output=True,
                          timeout=35, check=True).stdout.strip()


def cleanup(command, value, apply=False):
    ids = parse_ids(value)
    result = execute(command, statement(ids))
    if not re.fullmatch(r"[0-9a-f]{32}\|\d+\|\d+\|\d+",result):
        raise ValueError()
    fingerprint, total, active, logs = result.split("|")
    print(f"ID {ids} · Заявок {total} · Занимают время {active} · Уведомлений {logs}")
    if not apply:
        print("Только просмотр. Изменений нет.")
        return
    if not sys.stdin.isatty():
        raise ValueError()
    answer = "DELETE TEST " + ids
    if input("Владелец подтверждает тестовые ID. Введите "+answer+"\n") != answer:
        raise ValueError()
    execute(command, statement(ids, fingerprint))
    print("Транзакция завершена. Клиенты и расписание сохранены.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--ids",required=True)
    parser.add_argument("--apply",action="store_true")
    args = parser.parse_args()
    try:
        container = execute(["docker","ps","--no-trunc","-q",
            "--filter","label=com.docker.compose.project=slotguard",
            "--filter","label=com.docker.compose.service=postgres"],"")
        if not re.fullmatch("[0-9a-f]{64}", container):
            raise ValueError()
        cleanup(["docker","exec","-i",container,"sh","-ec",
            'exec psql -X -w -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            args.ids,args.apply)
    except (ValueError, EOFError, OSError, subprocess.SubprocessError):
        sys.exit("STOP. Проверьте ID, связи, подтверждение и доступ к БД. При обрыве повторите просмотр.")
