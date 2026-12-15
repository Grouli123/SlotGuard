// Isolated entry point. Never import config, dotenv, database or Shield here.
import { publicPages, runInfo } from "./bots/clientBot";
import { CONTACTS, NOT_BOOKABLE } from "./content/siteContent";
import { CATALOG } from "./content/catalog";

// Only the dedicated Compose service and base Node image supply these variables.
const infoEnvironment = new Set([
  "NODE_ENV",
  "DATA_POLICY",
  "TELEGRAM_ENABLED",
  "TELEGRAM_CLIENT_MODE",
  "TELEGRAM_INFO_TOKEN",
  "HOSTNAME",
  "PATH",
  "HOME",
  "NODE_VERSION",
  "YARN_VERSION",
  "TERM",
  "TZ",
  "LANG",
  "LC_ALL",
]);

async function start() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    const mode = process.env.TELEGRAM_CLIENT_MODE || "off";
    if (mode === "off") {
      // Existing always-on Compose service must stay idle without a restart loop.
      const timer = setInterval(() => {}, 3600000);
      await new Promise<void>((resolve) =>
        controller.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      clearInterval(timer);
      return;
    }
    const token = process.env.TELEGRAM_INFO_TOKEN;
    if (
      mode !== "info" ||
      process.env.DATA_POLICY !== "RU_STRICT" ||
      process.env.TELEGRAM_ENABLED !== "false" ||
      !token ||
      !/^\d+:[a-zA-Z0-9_-]+$/.test(token) ||
      Object.keys(process.env).some((key) => !infoEnvironment.has(key))
    )
      throw Error("Configuration rejected");
    const pages = publicPages(
      CATALOG.filter((s) => !NOT_BOOKABLE.includes(s.name)),
      CONTACTS,
    );
    await runInfo(token, pages, controller.signal);
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}
void start().catch(() => {
  console.error("Telegram info failed to start");
  process.exitCode = 1;
});
