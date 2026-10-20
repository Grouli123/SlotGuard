-- Из какого чата мессенджера создана запись (id пользователя Telegram/VK/MAX). По нему бот
-- показывает «Активные записи» и шлёт уведомления, даже если клиент с этим телефоном уже
-- был в базе (например, записывался на сайте) и к нему ещё не привязан мессенджер.
ALTER TABLE "bookings" ADD COLUMN "channel_user_id" TEXT;
CREATE INDEX "bookings_channel_channel_user_id_idx" ON "bookings"("channel", "channel_user_id");

-- Уже созданные из ботов записи: id чата — первая часть ключа идемпотентности бота
-- («<id чата>-<услуга>-<время>», см. bookingConversation.confirm).
UPDATE "bookings"
SET "channel_user_id" = substring("idempotency_key" from '^(-?[0-9]+)-')
WHERE "channel" IN ('telegram', 'vk', 'max')
  AND "channel_user_id" IS NULL
  AND "idempotency_key" ~ '^-?[0-9]+-[0-9]+-';
