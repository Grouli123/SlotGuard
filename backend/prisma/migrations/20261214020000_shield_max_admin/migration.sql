-- AlterTable
ALTER TABLE "ShieldDelivery" ADD COLUMN     "acceptedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "ShieldMaxTask" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "page" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "started" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMPTZ(3),

    CONSTRAINT "ShieldMaxTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShieldWindow" (
    "key" TEXT NOT NULL,
    "until" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ShieldWindow_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "ShieldMaxTask_state_nextAt_idx" ON "ShieldMaxTask"("state", "nextAt");

-- CreateIndex
CREATE INDEX "ShieldMaxTask_actor_createdAt_idx" ON "ShieldMaxTask"("actor", "createdAt");

-- CreateIndex
CREATE INDEX "ShieldMaxTask_createdAt_idx" ON "ShieldMaxTask"("createdAt");

-- CreateIndex
CREATE INDEX "ShieldDelivery_channel_lastAt_idx" ON "ShieldDelivery"("channel", "lastAt");
