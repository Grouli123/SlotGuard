import crypto from "node:crypto";
import argon2 from "argon2";
import { authenticator } from "otplib";
import { prisma } from "../db";

export const TOTP_ISSUER = "Ла Ви — админка";
// ±1 шаг (30 с): код из телефона с немного убежавшими часами всё ещё принимается.
authenticator.options = { window: 1 };

const BACKUP_CODE_COUNT = 10;
// Без похожих символов (0/o, 1/l/i), чтобы код было легко переписать с бумаги.
const BACKUP_CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function isTotpFormat(code: string): boolean {
  return /^\d{6}$/.test(code);
}

// Номер 30-секундного шага, к которому относится код, или null, если код неверный.
export function totpStep(code: string, secret: string): number | null {
  if (!isTotpFormat(code)) return null;
  const delta = authenticator.checkDelta(code, secret);
  if (delta === null) return null;
  return Math.floor(Date.now() / 1000 / authenticator.allOptions().step) + delta;
}

// Принимает код, только если его шаг новее последнего принятого, и запоминает шаг.
// Перехваченный (подсмотренный) код нельзя использовать второй раз в течение его 30–90 с.
export async function consumeTotp(adminId: number, code: string, secret: string): Promise<boolean> {
  const step = totpStep(code, secret);
  if (step === null) return false;
  const { count } = await prisma.admin.updateMany({
    where: { id: adminId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
    data: { totpLastStep: step },
  });
  return count === 1;
}

// Резервный код вида «abcde-fghjk»: 10 символов из 31 ≈ 49 бит энтропии.
function generateBackupCode(): string {
  const chars = Array.from({ length: 10 }, () => BACKUP_CODE_ALPHABET[crypto.randomInt(BACKUP_CODE_ALPHABET.length)]);
  return `${chars.slice(0, 5).join("")}-${chars.slice(5).join("")}`;
}

export function normalizeBackupCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, "");
}

// Новые коды заменяют все прежние. Возвращает коды открытым текстом — показать один раз.
export async function regenerateBackupCodes(adminId: number): Promise<string[]> {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, generateBackupCode);
  const hashes = await Promise.all(codes.map((c) => argon2.hash(normalizeBackupCode(c))));
  await prisma.$transaction([
    prisma.adminBackupCode.deleteMany({ where: { adminId } }),
    prisma.adminBackupCode.createMany({ data: hashes.map((codeHash) => ({ adminId, codeHash })) }),
  ]);
  return codes;
}

// Проверяет резервный код и сразу гасит его; повторно тот же код не сработает.
export async function consumeBackupCode(adminId: number, code: string): Promise<boolean> {
  const normalized = normalizeBackupCode(code);
  if (normalized.length !== 10) return false;
  const unused = await prisma.adminBackupCode.findMany({ where: { adminId, usedAt: null } });
  for (const row of unused) {
    if (await argon2.verify(row.codeHash, normalized).catch(() => false)) {
      // Условие usedAt: null — против гонки двух одновременных входов с одним кодом.
      const { count } = await prisma.adminBackupCode.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      return count === 1;
    }
  }
  return false;
}

// Второй фактор: TOTP из приложения или резервный код.
export async function verifySecondFactor(
  admin: { id: number; totpSecret: string | null },
  code: string | undefined
): Promise<"totp" | "backup_code" | null> {
  if (!admin.totpSecret || !code) return null;
  const trimmed = code.trim();
  if (await consumeTotp(admin.id, trimmed, admin.totpSecret)) return "totp";
  if (!isTotpFormat(trimmed) && (await consumeBackupCode(admin.id, trimmed))) return "backup_code";
  return null;
}
