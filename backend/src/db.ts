import { PrismaClient } from "@prisma/client";
import { config } from "./config";

// sg_runtime has 12 connections. Leave room for a second process during a restart.
// Keep the original URL byte-for-byte, including encoded credentials and options.
export function runtimeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error("Invalid database configuration");
  }
  if (url.username !== "sg_runtime" || url.searchParams.has("connection_limit")) return raw;
  const [base, fragment] = raw.split(/#(.*)/s);
  return (
    base +
    (base.includes("?") ? "&" : "?") +
    "connection_limit=5" +
    (fragment === undefined ? "" : "#" + fragment)
  );
}

export const prisma = new PrismaClient({ datasourceUrl: runtimeUrl(config.databaseUrl) });
