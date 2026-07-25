import { Prisma, PrismaClient } from "@prisma/client";

type TxClient = PrismaClient | Prisma.TransactionClient;

export function writeAudit(
  tx: TxClient,
  params: {
    entityType: string;
    entityId: number;
    action: string;
    actor: string;
    details?: Record<string, unknown>;
  }
) {
  return tx.auditLog.create({
    data: {
      entityType: params.entityType,
      entityId: params.entityId,
      action: params.action,
      actor: params.actor,
      details: params.details as Prisma.InputJsonValue | undefined,
    },
  });
}
