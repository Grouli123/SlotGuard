-- Администратор вошёл со слабым/учебным паролем: до смены пароля доступна только смена пароля
ALTER TABLE "admins" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;
