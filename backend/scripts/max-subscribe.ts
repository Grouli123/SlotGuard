/**
 * Подписывает бота MAX на вебхук: npm run max:subscribe -- https://<домен>/webhook/max
 * Без аргумента берёт MAX_WEBHOOK_URL из .env. Нужно один раз (и при смене домена):
 * подписка хранится на стороне MAX. Токен и секрет — из backend/.env, в вывод не попадают.
 */
import "dotenv/config";
import { maxGetSubscriptions, maxSubscribe } from "../src/lib/maxApi";
import { config } from "../src/config";

const UPDATE_TYPES = ["bot_started", "message_created", "message_callback"];

(async () => {
  const url = process.argv[2] ?? process.env.MAX_WEBHOOK_URL;
  if (!url || !/^https:\/\/[^:/]+\/webhook\/max$/.test(url)) {
    console.error("Укажите адрес вида https://<домен>/webhook/max (только HTTPS, без порта)");
    process.exit(1);
  }
  if (!config.max.botToken || !config.max.webhookSecret) {
    console.error("В backend/.env не заданы MAX_BOT_TOKEN и/или MAX_WEBHOOK_SECRET");
    process.exit(1);
  }
  const ok = await maxSubscribe(url, config.max.webhookSecret, UPDATE_TYPES);
  console.log(ok ? `Подписка оформлена: ${url}` : "Не удалось оформить подписку (см. ошибку выше)");
  for (const s of await maxGetSubscriptions()) console.log(`- ${s.url} [${(s.update_types ?? []).join(", ")}]`);
  process.exitCode = ok ? 0 : 1;
})();
