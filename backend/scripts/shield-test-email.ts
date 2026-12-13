import { sendEmail } from "../src/lib/incidents";
import { randomUUID } from "node:crypto";

if (process.argv[2] !== "--send-to-test-recipient") {
  console.error("Explicit test recipient confirmation required");
  process.exitCode = 1;
} else {
  sendEmail("SlotGuard • проверка резервного канала", randomUUID(), true)
    .catch(() => false)
    .then((ok) => {
      console.log(ok ? "Accepted by provider. Verify receipt separately." : "Delivery not confirmed");
      if (!ok) process.exitCode = 1;
    });
}
