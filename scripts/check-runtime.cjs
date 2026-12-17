// Feed to "node -" in the backend image. No polling, HTTP, SMTP or customer queries.
let step = "CONFIG";
async function check() {
  const { config, assertSecureConfig } = require("./dist/config");
  const { allowed } = require("./dist/shield/policy");
  const { maxSettings } = require("./dist/shield/max");
  const { smtpSettings } = require("./dist/shield/smtp");
  const env = process.env;
  assertSecureConfig();
  step = "STRICT";
  if (config.nodeEnv !== "production" || env.DATA_POLICY !== "RU_STRICT" || env.TELEGRAM_ENABLED !== "false" ||
      allowed("telegram") || config.channelApiKeysByName.has("telegram") || env.TELEGRAM_INFO_TOKEN) throw Error();
  step = "CAPTCHA";
  if (
      !allowed("captcha") || !config.smartCaptchaServerKey?.startsWith("ysc2_")) throw Error();
  step = "SMTP";
  if (!smtpSettings()) throw Error();
  step = "CHANNELS";
  if (
      !config.vk.groupToken || !config.vk.groupId || !config.max.botToken ||
      !["site","max","vk"].every(name=>config.channelApiKeysByName.has(name))) throw Error();
  step = "ADMIN";
  if (env.SHIELD_MAX_ADMIN_ENABLED==="true" && (!maxSettings() ||
      (env.SHIELD_MAX_DAILY_ENABLED==="true" && !maxSettings().daily))) throw Error();

  step = "DB";
  const { prisma } = require("./dist/db");
  try {
    const [row] = await prisma.$queryRaw`
      SELECT current_user = 'sg_runtime' AND NOT rolsuper AND NOT rolbypassrls
        AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT has_schema_privilege('public','CREATE')
        AND NOT has_table_privilege('clients','DELETE')
        AND NOT has_table_privilege('audit_log','DELETE')
        AND has_table_privilege('audit_log','INSERT')
        AND has_table_privilege('clients','INSERT')
        AND has_table_privilege('admins','UPDATE')
        AND has_table_privilege('bookings','INSERT')
        AND has_table_privilege('bookings','UPDATE')
        AND has_table_privilege('"ShieldDelivery"','INSERT')
        AND has_table_privilege('"ShieldMaxTask"','INSERT')
        AND has_sequence_privilege(pg_get_serial_sequence('bookings','id'),'USAGE')
        AS ready FROM pg_roles WHERE rolname=current_user`;
    if (!row?.ready) throw Error();
  } finally {
    await prisma.$disconnect();
  }
}
check().then(()=>console.log("Runtime configuration and selected privileges OK")).catch(()=>{
  console.log("FAIL " + step);
  console.error("STOP: check application configuration and sg_runtime grants locally");
  process.exitCode = 1;
});
