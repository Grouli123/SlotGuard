-- CreateEnum
CREATE TYPE "ServiceCategory" AS ENUM ('manual', 'apparatus');
CREATE TYPE "ServiceKind" AS ENUM ('single', 'complex');
CREATE TYPE "ReferralStatus" AS ENUM ('pending', 'granted', 'denied');

-- AlterTable
ALTER TABLE "services" ADD COLUMN "category" "ServiceCategory" NOT NULL DEFAULT 'manual';
ALTER TABLE "services" ADD COLUMN "kind" "ServiceKind" NOT NULL DEFAULT 'single';

-- CreateIndex (name must be unique going forward — catalog items are addressed by name)
CREATE UNIQUE INDEX "services_name_key" ON "services"("name");

-- CreateTable
CREATE TABLE "referrals" (
    "id" SERIAL NOT NULL,
    "referrer_phone" TEXT NOT NULL,
    "referee_phone" TEXT NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'pending',
    "first_visit_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "referrals_referee_phone_key" ON "referrals"("referee_phone");
CREATE INDEX "referrals_referrer_phone_idx" ON "referrals"("referrer_phone");
