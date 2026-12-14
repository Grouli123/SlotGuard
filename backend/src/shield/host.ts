import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";
import { observe } from "../lib/incidents";
export const components = [
  "server",
  "ram",
  "disk",
  "inodes",
  "network",
  "ssh",
  "firewall",
  "waf",
  "integrity",
  "updates",
  "containers",
  "nginx",
  "certificate",
  "vulnerabilities",
  "panel",
  "fail2ban",
] as const;
const state = z.enum(["ok", "failed", "unknown", "warning", "disabled"]);
const data = z
  .object({
    version: z.literal(1),
    at: z.number().int().positive(),
    checks: z.partialRecord(z.enum(components), state),
    metrics: z
      .object({
        cpu: z.number().min(0).max(100).optional(),
        ram: z.number().min(0).max(100),
        disk: z.number().min(0).max(100),
        inodes: z.number().min(0).max(100),
        connections: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export async function hostReport(path = process.env.SHIELD_HOST_REPORT, now = Date.now(), uid = 0) {
  if (!path) return { state: "unconfigured" } as const;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const meta = await file.stat();
      if (!meta.isFile() || meta.uid !== uid || meta.nlink !== 1 || meta.mode & 0o027 || meta.size > 8192)
        throw Error();
      const buf = Buffer.alloc(8193);
      const n = (await file.read(buf, 0, buf.length, 0)).bytesRead;
      if (n !== meta.size) throw Error();
      const report = data.parse(JSON.parse(buf.subarray(0, n).toString()));
      if (report.at > now + 5000 || Math.abs(report.at - meta.mtimeMs) > 30000) throw Error();
      if (now - report.at > 180000) return { state: "stale" } as const;
      return { state: "ok", ...report } as const;
    } finally {
      await file.close();
    }
  } catch {
    return { state: "missing" } as const;
  }
}
export async function checkHost() {
  const report = await hostReport();
  if (report.state === "unconfigured") return;
  await observe("host-report", report.state);
  if (report.state !== "ok") return;
  for (const name of components) {
    const value = report.checks[name];
    if (value && value !== "unknown" && value !== "disabled") await observe(name, value, new Date(report.at));
  }
}
