import cron from "node-cron";
import { config } from "./config";
import { autoCancelExpired } from "./services/slotBooking";

export function startScheduler() {
  const minutes = Math.max(1, config.autoCancelCheckIntervalMinutes);
  const expression = `*/${minutes} * * * *`;

  cron.schedule(expression, async () => {
    try {
      const cancelled = await autoCancelExpired();
      if (cancelled > 0) {
        console.log(`Auto-cancelled ${cancelled} expired pending booking(s)`);
      }
    } catch (err) {
      console.error("Auto-cancel scheduler run failed:", err);
    }
  });

  console.log(`Auto-cancel scheduler started (every ${minutes} min)`);
}
