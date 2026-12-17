"""Run only on a fresh isolated fixture created by scripts/test-runtime.sh."""
import io
import os
import subprocess
from contextlib import redirect_stdout
from unittest.mock import patch
from cleanup_test_bookings import cleanup, execute, statement, parse_ids

if __name__ == "__main__":
    if (os.getenv("PGDATABASE"),os.getenv("PGUSER"),os.getenv("PGHOST")) != ("shield_test","fixture_owner","127.0.0.1"):
        raise SystemExit(2)
    cmd=["psql","-XwqAt","-v","ON_ERROR_STOP=1"]
    def sql(q):
        return execute(cmd,q)
    def denied(fn):
        try:
            fn()
        except (ValueError,subprocess.CalledProcessError):
            return
        raise AssertionError("expected refusal")
    for bad in ["","1,1","1;2","-1","1,","0"]:
        denied(lambda:parse_ids(bad))
    sql("""
    INSERT INTO masters(id,name) VALUES(-1,'fixture');
    INSERT INTO services(id,name,duration_minutes,price,updated_at) VALUES(-1,'fixture',60,1,now());
    INSERT INTO clients(id,name,phone) VALUES(-1,'private-synthetic','+70000000000');
    INSERT INTO time_slots(id,master_id,start_at,end_at,updated_at)
      VALUES(-1,-1,'2032-01-01 09:00','2032-01-01 19:00',now());
    INSERT INTO bookings(id,master_id,service_id,client_id,start_at,end_at,channel,status)
      SELECT n,-1,-1,-1,'2032-01-01 09:00'::timestamp+n*interval '1 hour',
      '2032-01-01 10:00'::timestamp+n*interval '1 hour','site','confirmed' FROM generate_series(1,5)n;
    INSERT INTO notifications_log(booking_id,channel,type,status) VALUES(1,'site','fixture','accepted');
    UPDATE bookings SET visited_at=now() WHERE id=3;
    UPDATE bookings SET course_sessions=5 WHERE id=4;
    INSERT INTO referrals(referrer_phone,referee_phone,granted_by_booking_id) VALUES('fake1','fake2',5);
    """)
    for bad in ["1,6","1,3","1,4","1,5"]:
        denied(lambda:cleanup(cmd,bad))
    with redirect_stdout(io.StringIO()) as out:
        cleanup(cmd,"1")
        with patch("sys.stdin.isatty",return_value=True),patch("builtins.input",return_value="NO"):
            denied(lambda:cleanup(cmd,"1",True))
        old=sql(statement("1")).split("|")[0]
        sql("UPDATE bookings SET expires_at=now() WHERE id=1")
        denied(lambda:sql(statement("1",old)))
        assert sql("SELECT count(*) FROM bookings")=="5"
        assert sql("SELECT count(*) FROM notifications_log")=="1"
        with patch("sys.stdin.isatty",return_value=True),patch("builtins.input",return_value="DELETE TEST 1"):
            cleanup(cmd,"1",True)
    assert "private" not in out.getvalue() and "+7" not in out.getvalue()
    assert sql("SELECT count(*) FROM bookings")=="4"
    assert sql("SELECT count(*) FROM clients")=="1"
    assert sql("SELECT count(*) FROM notifications_log")=="0"
    assert sql("""SELECT count(*) FROM time_slots t WHERE status='free' AND NOT EXISTS
      (SELECT FROM bookings b WHERE b.master_id=t.master_id AND start_at<'2032-01-01 11:00'
       AND end_at>'2032-01-01 10:00')""")=="1"
    print("OK: preview, validation, dependencies, confirmation, race, cleanup, availability")
