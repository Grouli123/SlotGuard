-- Защита от повторного TOTP-кода и отзыв сессий администратора (версия токенов).
-- AlterTable
ALTER TABLE "admins" ADD COLUMN     "token_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totp_last_step" INTEGER;
