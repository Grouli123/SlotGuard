import {dailyReview} from "./services/privacy";
import {safeError} from "./lib/processSafety";
import { extendSchedules } from "./services/schedule";
import cron from "node-cron";
import { config } from "./config";
import { autoCancelExpired } from "./services/slotBooking";
import { sendTodayReminders } from "./lib/clientNotifications";

export function startScheduler() {
  const review=()=>dailyReview().catch(()=>safeError("privacy review"));
  void review(); cron.schedule("10 4 * * *",review,{timezone:"Europe/Moscow"});
  const extend = () => extendSchedules().catch(err => safeError("scheduler"));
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
      safeError("scheduler");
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
      safeError("scheduler");
    }
  });

  console.log("Visit reminder scheduler started");
}
