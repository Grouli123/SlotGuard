-- Купленные курсы и списание сеансов с них на визитах (см. CourseSubscription в schema.prisma).
CREATE TYPE "CourseStatus" AS ENUM ('active', 'completed');

CREATE TABLE "course_subscriptions" (
    "id" SERIAL NOT NULL,
    "client_phone" TEXT NOT NULL,
    "service_id" INTEGER NOT NULL,
    "sessions_total" INTEGER NOT NULL,
    "sessions_used" INTEGER NOT NULL DEFAULT 0,
    "price" DECIMAL(10,2) NOT NULL,
    "valid_until" TIMESTAMP(3) NOT NULL,
    "status" "CourseStatus" NOT NULL DEFAULT 'active',
    "source_booking_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "course_subscriptions_source_booking_id_key" ON "course_subscriptions"("source_booking_id");
CREATE INDEX "course_subscriptions_client_phone_service_id_idx" ON "course_subscriptions"("client_phone", "service_id");

ALTER TABLE "course_subscriptions" ADD CONSTRAINT "course_subscriptions_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bookings" ADD COLUMN "course_subscription_id" INTEGER;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_course_subscription_id_fkey"
  FOREIGN KEY ("course_subscription_id") REFERENCES "course_subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
