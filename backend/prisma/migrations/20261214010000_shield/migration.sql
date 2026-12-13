-- CreateTable
CREATE TABLE "ShieldEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "payload" BYTEA,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShieldEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShieldIncident" (
    "id" TEXT NOT NULL,
    "openKey" TEXT,
    "source" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "firstAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "repeats" INTEGER NOT NULL DEFAULT 1,
    "ackAt" TIMESTAMPTZ(3),
    "ackBy" INTEGER,
    "recoveredAt" TIMESTAMPTZ(3),

    CONSTRAINT "ShieldIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShieldDelivery" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMPTZ(3),

    CONSTRAINT "ShieldDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShieldReading" (
    "source" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL,
    "successAt" TIMESTAMPTZ(3),

    CONSTRAINT "ShieldReading_pkey" PRIMARY KEY ("source")
);

-- CreateIndex
CREATE INDEX "ShieldEvent_state_nextAt_idx" ON "ShieldEvent"("state", "nextAt");

-- CreateIndex
CREATE INDEX "ShieldEvent_createdAt_idx" ON "ShieldEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShieldIncident_openKey_key" ON "ShieldIncident"("openKey");

-- CreateIndex
CREATE INDEX "ShieldIncident_recoveredAt_idx" ON "ShieldIncident"("recoveredAt");

-- CreateIndex
CREATE INDEX "ShieldIncident_lastAt_idx" ON "ShieldIncident"("lastAt");

-- CreateIndex
CREATE INDEX "ShieldDelivery_state_nextAt_idx" ON "ShieldDelivery"("state", "nextAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShieldDelivery_incidentId_channel_phase_key" ON "ShieldDelivery"("incidentId", "channel", "phase");

-- AddForeignKey
ALTER TABLE "ShieldDelivery" ADD CONSTRAINT "ShieldDelivery_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "ShieldIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
