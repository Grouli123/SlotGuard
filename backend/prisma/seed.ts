import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";

const prisma = new PrismaClient();

async function main() {
  const adminLogin = process.env.SEED_ADMIN_LOGIN ?? "admin";
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "changeme123";

  const passwordHash = await argon2.hash(adminPassword);
  await prisma.admin.upsert({
    where: { login: adminLogin },
    update: {},
    create: { login: adminLogin, passwordHash, role: "admin" },
  });
  console.log(
    `Admin ready: login="${adminLogin}" password="${adminPassword}" (задайте SEED_ADMIN_LOGIN/SEED_ADMIN_PASSWORD в .env, чтобы изменить)`
  );

  const master = await prisma.master.upsert({
    where: { id: 1 },
    update: {},
    create: { name: "Мастер", phone: null, isActive: true },
  });

  await prisma.service.upsert({
    where: { id: 1 },
    update: {},
    create: {
      name: "Классический массаж",
      description: "Классический массаж спины и шеи",
      durationMinutes: 60,
      price: 2500,
      isActive: true,
    },
  });

  await prisma.service.upsert({
    where: { id: 2 },
    update: {},
    create: {
      name: "Аппаратный массаж",
      description: "Аппаратный массаж всего тела",
      durationMinutes: 90,
      price: 3500,
      isActive: true,
    },
  });

  console.log(`Master ready: id=${master.id}`);
  console.log("Seed complete. Сгенерируйте сетку слотов через POST /api/admin/slots/generate.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
