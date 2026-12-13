import { extendSchedules } from "./services/schedule";
import cron from "node-cron";
import { config } from "./config";
import { autoCancelExpired } from "./services/slotBooking";
import { sendTodayReminders } from "./lib/clientNotifications";

export function startScheduler() {
  const extend = () => extendSchedules().catch(err => console.error("Schedule extension failed", err));
  void extend();
  cron.schedule("5 * * * *", extend);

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

  const reminderMinutes = Math.max(1, config.reminderCheckIntervalMinutes);
  const reminderExpression = `*/${reminderMinutes} * * * *`;

  cron.schedule(reminderExpression, async () => {
    try {
      const sent = await sendTodayReminders();
      if (sent > 0) {
        console.log(`Sent ${sent} visit reminder(s)`);
      }
    } catch (err) {
      console.error("Reminder scheduler run failed:", err);
    }
  });

  console.log(`Visit reminder scheduler started (${config.reminderHoursBefore} h before, every ${reminderMinutes} min)`);
}
