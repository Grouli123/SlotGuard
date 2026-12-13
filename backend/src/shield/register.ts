import { subscribe, readBotId } from "./max";

async function main() {
  if (process.argv[2] === "--show-bot-id") {
    // Only the bot identifier. Never print raw API responses or an owner ID.
    console.log("MAX bot ID", await readBotId());
    return;
  }
  if (process.argv[2] !== "--register-admin-webhook") throw Error();
  if (!(await subscribe())) throw Error();
  console.log("Subscription accepted. Verify in Security Shield.");
}
main().catch(() => {
  console.error("Not confirmed. Check admin configuration, TLS and existing subscriptions.");
  process.exitCode = 1;
});
