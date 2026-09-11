-- Переход от «слот = услуга» к «слот = окно доступности + буферы».
-- time_slots становится фоном открытых часов (без serviceId), а bookings хранит
-- фактическое время процедуры напрямую (master_id/start_at/end_at), а не через FK на слот.

-- 1. Добавляем новые колонки на bookings как nullable, чтобы забэкфилить из time_slots.
ALTER TABLE "bookings" ADD COLUMN "master_id" INTEGER;
ALTER TABLE "bookings" ADD COLUMN "start_at" TIMESTAMP(3);
ALTER TABLE "bookings" ADD COLUMN "end_at" TIMESTAMP(3);

-- 2. Бэкфилл из существующих записей — переносим время/мастера с текущего слота брони,
-- прежде чем колонка slot_id будет удалена.
UPDATE "bookings" b
SET "master_id" = ts."master_id",
    "start_at" = ts."start_at",
    "end_at" = ts."end_at"
FROM "time_slots" ts
WHERE ts."id" = b."slot_id";

-- 3. Теперь можно сделать колонки обязательными.
ALTER TABLE "bookings" ALTER COLUMN "master_id" SET NOT NULL;
ALTER TABLE "bookings" ALTER COLUMN "start_at" SET NOT NULL;
ALTER TABLE "bookings" ALTER COLUMN "end_at" SET NOT NULL;

-- 4. Убираем связь bookings -> time_slots (бронь больше не занимает конкретный слот-ячейку).
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_slot_id_fkey";
DROP INDEX "bookings_slot_id_idx";
ALTER TABLE "bookings" DROP COLUMN "slot_id";

-- 5. time_slots больше не привязан к услуге — это окно доступности, не бронируемая ячейка.
ALTER TABLE "time_slots" DROP CONSTRAINT "time_slots_service_id_fkey";
ALTER TABLE "time_slots" DROP COLUMN "service_id";

-- 6. Старые индексы/уникальность больше не имеют смысла (окна могут дробиться при блокировке).
DROP INDEX "time_slots_master_id_start_at_key";
DROP INDEX "time_slots_start_at_status_idx";

-- 7. Новые индексы под проверку пересечений по мастеру.
CREATE INDEX "bookings_master_id_status_start_at_idx" ON "bookings"("master_id", "status", "start_at");
CREATE INDEX "time_slots_master_id_start_at_idx" ON "time_slots"("master_id", "start_at");

-- 8. FK на мастера для брони.
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "masters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
