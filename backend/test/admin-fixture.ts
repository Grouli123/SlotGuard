import { prisma } from "../src/db";
import { config } from "../src/config";

// The isolated runtime harness pre-creates test logins before dropping privileges.
export function fixtureAdmin(data: { login: string; passwordHash: string; totpSecret?: string }) {
  return new URL(config.databaseUrl).username === "sg_runtime"
    ? prisma.admin.update({ where: { login: data.login }, data })
    : prisma.admin.create({ data });
}
