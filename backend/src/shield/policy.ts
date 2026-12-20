import "dotenv/config";
import {external} from "./network";

const production=()=>process.env.NODE_ENV==="production";
const services = ["telegram", "vk", "max", "max-admin", "captcha", "site", "smtp"] as const;
type Service = (typeof services)[number];
export const strict = () => production() || ![undefined, "COMPAT"].includes(process.env.DATA_POLICY);
const evidence = (s: Service) =>
  (process.env.RU_APPROVED || "")
    .split(",")
    .map((x) => x.trim())
    .includes(s);
export function allowed(s: Service) {
  if (strict() && process.env.DATA_POLICY !== "RU_STRICT") return false;
  if (!services.includes(s)) return false;
  if (s === "telegram") return !strict() && (process.env.TELEGRAM_ENABLED ?? "true") === "true";
  if (s === "smtp") return evidence(s);
  return !strict() || (process.env.DATA_POLICY === "RU_STRICT" && evidence(s));
}
const hosts: Record<string, string[]> = {
  telegram: ["api.telegram.org"],
  vk: ["api.vk.com"],
  max: ["platform-api.max.ru", "platform-api2.max.ru"],
  "max-admin": ["platform-api2.max.ru"],
  captcha: ["smartcaptcha.cloud.yandex.ru"],
  site: ["lavie-massage.ru", "www.lavie-massage.ru"],
};
let blocked = 0;
export const deniedCount=()=>blocked;
export const analyticsAllowed=()=>process.env.METRIKA_ENABLED==="true" &&
  (process.env.RU_APPROVED||"").split(",").some(x=>x.trim()==="metrika") &&
  (!strict() || process.env.DATA_POLICY==="RU_STRICT");
export const policyReport = () => ({
  browserRestricted: strict(),
  metrikaApproved: analyticsAllowed(),
  mode: strict() ? (process.env.DATA_POLICY === "RU_STRICT" ? "RU_STRICT" : "Ошибка режима") : "COMPAT",
  blocked,
  services: services.map((name) => ({
    name,
    allowed: allowed(name),
    approved: name !== "telegram" && evidence(name),
  })),
});
export function transport(service: Service | "internal") {
  return async (input: string | URL, options: RequestInit = {}) => {
    const url = new URL(input);
    const permitted =
      service === "internal"
        ? !strict() ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1", "backend"].includes(url.hostname))
        : allowed(service) &&
          (!strict() || (url.protocol === "https:" && !url.port && hosts[service]?.includes(url.hostname)));
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || !permitted || url.username || url.password) {
      blocked++;
      throw Error("Policy denied");
    }
    return globalThis.fetch(input, { ...options, ...(strict()&&service!=="internal"?{dispatcher:external as unknown as RequestInit["dispatcher"]}:{}), redirect: "error" });
  };
}
