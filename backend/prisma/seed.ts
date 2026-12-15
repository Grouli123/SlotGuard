import "dotenv/config";
import { CATALOG } from "../src/content/catalog";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

const prisma = new PrismaClient();

async function main() {
  const adminLogin = process.env.SEED_ADMIN_LOGIN ?? "admin";
  const DEV_DEFAULT_PASSWORD = "changeme123";
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? DEV_DEFAULT_PASSWORD;

  // На боевом сервере учебный или короткий пароль администратора недопустим: админка открывает
  // доступ ко всем записям и телефонам клиентов.
  if (process.env.NODE_ENV === "production" && (adminPassword === DEV_DEFAULT_PASSWORD || adminPassword.length < 12)) {
    throw new Error("Задайте SEED_ADMIN_PASSWORD длиной от 12 символов перед сидом в production");
  }

  const passwordHash = await argon2.hash(adminPassword);
  await prisma.admin.upsert({
    where: { login: adminLogin },
    update: {},
    create: { login: adminLogin, passwordHash, role: "admin" },
  });
  // Пароль в консоль не печатаем: логи деплоя часто хранятся и пересылаются.
  console.log(
    `Admin ready: login="${adminLogin}"` +
      (adminPassword === DEV_DEFAULT_PASSWORD
        ? ' — ВНИМАНИЕ: учебный пароль по умолчанию, смените его (SEED_ADMIN_PASSWORD) до запуска в интернет'
        : "")
  );

  const master = await prisma.master.upsert({
    where: { id: 1 },
    update: {},
    create: { name: "Мастер", phone: null, isActive: true },
  });

  for (const item of CATALOG) {
    await prisma.service.upsert({
      where: { name: item.name },
      update: {
        description: item.description,
        durationMinutes: item.durationMinutes,
        price: item.price,
        category: item.category,
        kind: item.kind,
        isActive: true,
      },
      create: {
        name: item.name,
        description: item.description,
        durationMinutes: item.durationMinutes,
        price: item.price,
        category: item.category,
        kind: item.kind,
        isActive: true,
      },
    });
  }

  // Услуги, переименованные или убранные из каталога (напр. Кавитация/RF-лифтинг — их нет
  // на реальном аппарате LPG BEAUTY OK), upsert по имени не трогает — деактивируем отдельно,
  // чтобы они не оставались видимыми клиентам в боте/на сайте.
  const currentNames = CATALOG.map((item) => item.name);
  const deactivated = await prisma.service.updateMany({
    where: { name: { notIn: currentNames }, isActive: true },
    data: { isActive: false },
  });

  console.log(`Master ready: id=${master.id}`);
  console.log(`Catalog ready: ${CATALOG.length} services/complexes upserted.`);
  if (deactivated.count > 0) {
    console.log(`Deactivated ${deactivated.count} old service(s) no longer in the catalog.`);
  }
  console.log("Seed complete. Сгенерируйте сетку слотов через POST /api/admin/slots/generate.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
