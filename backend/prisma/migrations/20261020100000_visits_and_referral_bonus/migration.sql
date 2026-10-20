-- Факт визита: мастер отмечает «Клиент пришёл» и какую скидку применил.
-- Первый визит и бонусы «Приведи друга» считаются по состоявшимся визитам, а не по заявкам.
ALTER TABLE "bookings" ADD COLUMN "visited_at" TIMESTAMP(3);
ALTER TABLE "bookings" ADD COLUMN "visit_discount" TEXT;

-- Бонус пригласившему: на каком визите друга начислен и на каком визите потрачен.
ALTER TABLE "referrals" ADD COLUMN "granted_by_booking_id" INTEGER;
ALTER TABLE "referrals" ADD COLUMN "bonus_used_at" TIMESTAMP(3);
ALTER TABLE "referrals" ADD COLUMN "bonus_used_booking_id" INTEGER;

-- Бонус раньше начислялся при подтверждении заявки друга — теперь только после его визита.
-- Начисленные, но не подкреплённые визитом бонусы возвращаем в ожидание.
UPDATE "referrals" SET "status" = 'pending', "first_visit_at" = NULL WHERE "status" = 'granted';

-- Телефоны к единому виду +7XXXXXXXXXX (8 953…, +7 (953)…, 953… — один и тот же клиент).
UPDATE "clients" SET "phone" = '+7' || right(regexp_replace("phone", '\D', '', 'g'), 10)
  WHERE regexp_replace("phone", '\D', '', 'g') ~ '^[78][0-9]{10}$'
     OR regexp_replace("phone", '\D', '', 'g') ~ '^9[0-9]{9}$';
UPDATE "referrals" SET "referrer_phone" = '+7' || right(regexp_replace("referrer_phone", '\D', '', 'g'), 10)
  WHERE regexp_replace("referrer_phone", '\D', '', 'g') ~ '^[78][0-9]{10}$'
     OR regexp_replace("referrer_phone", '\D', '', 'g') ~ '^9[0-9]{9}$';
UPDATE "referrals" SET "referee_phone" = '+7' || right(regexp_replace("referee_phone", '\D', '', 'g'), 10)
  WHERE regexp_replace("referee_phone", '\D', '', 'g') ~ '^[78][0-9]{10}$'
     OR regexp_replace("referee_phone", '\D', '', 'g') ~ '^9[0-9]{9}$';
