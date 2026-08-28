import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const enable = process.argv[2] === "on";

/** Включить/выключить весь аппаратный раздел каталога одной командой, не удаляя услуги:
 *   npx tsx toggle_apparatus.ts on   — включить
 *   npx tsx toggle_apparatus.ts off  — выключить
 */
async function main() {
  const result = await prisma.service.updateMany({
    where: { category: "apparatus" },
    data: { isActive: enable },
  });
  console.log(`${enable ? "Enabled" : "Disabled"} ${result.count} apparatus service(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
