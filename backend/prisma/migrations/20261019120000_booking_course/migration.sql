-- AlterTable: заявка может быть на курс из 5 или 10 сеансов (первый сеанс — время этой записи)
ALTER TABLE "bookings" ADD COLUMN "course_sessions" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "bookings" ADD COLUMN "course_price" DECIMAL(10,2);
