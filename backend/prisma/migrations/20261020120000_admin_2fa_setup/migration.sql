-- Настройка 2FA из админки: ожидающий подтверждения TOTP-секрет и одноразовые резервные коды (только хэши).
-- AlterTable
ALTER TABLE "admins" ADD COLUMN     "totp_pending_secret" TEXT;
-- CreateTable
CREATE TABLE "admin_backup_codes" (
    "id" SERIAL NOT NULL,
    "admin_id" INTEGER NOT NULL,
    "code_hash" TEXT NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_backup_codes_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "admin_backup_codes_admin_id_idx" ON "admin_backup_codes"("admin_id");
-- AddForeignKey
ALTER TABLE "admin_backup_codes" ADD CONSTRAINT "admin_backup_codes_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
