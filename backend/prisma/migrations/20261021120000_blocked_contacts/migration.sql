-- Чёрный список: телефоны и аккаунты мессенджеров, с которых не принимаются заявки
-- (ложные записи, спам). Заполняет мастер в админке кнопкой «Отклонить и заблокировать».
CREATE TABLE "blocked_contacts" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "blocked_contacts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "blocked_contacts_kind_value_key" ON "blocked_contacts"("kind", "value");
