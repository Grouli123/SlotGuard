-- CreateTable
CREATE TABLE "schedule_rules" (
    "master_id" INTEGER NOT NULL,
    "pattern" JSONB NOT NULL,
    "next_date" TEXT NOT NULL,

    CONSTRAINT "schedule_rules_pkey" PRIMARY KEY ("master_id")
);

-- CreateTable
CREATE TABLE "schedule_closures" (
    "id" SERIAL NOT NULL,
    "master_id" INTEGER NOT NULL,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "schedule_closures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "schedule_closures_master_id_end_at_idx" ON "schedule_closures"("master_id", "end_at");

-- AddForeignKey
ALTER TABLE "schedule_rules" ADD CONSTRAINT "schedule_rules_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "masters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_closures" ADD CONSTRAINT "schedule_closures_master_id_fkey" FOREIGN KEY ("master_id") REFERENCES "masters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
