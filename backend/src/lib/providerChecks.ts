import {transport} from "../shield/policy";
import { config } from "../config";
import { safeEqual } from "./secureCompare";

async function request(service:"vk"|"max",url: string, options: RequestInit) {
  const res = await transport(service)(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw res.status;
  return (await res.json()) as any;
}

export async function checkProvider(provider: "vk" | "max") {
  try {
    if (provider === "max") {
      const { apiBaseUrl, botToken } = config.max;
      if (!botToken) return "unknown";
      const headers = { Authorization: botToken };
      const me = await request("max",apiBaseUrl + "/me", { headers });
      if (!me?.is_bot || !Number.isSafeInteger(me.user_id)) return "error";
      const expected = process.env.SHIELD_MAX_ID;
      if (expected && String(me.user_id) !== expected) return "identity";
      const { subscriptions } = await request("max",apiBaseUrl + "/subscriptions", { headers });
      if (!Array.isArray(subscriptions)) return "error";
      const url = process.env.SHIELD_MAX_WEBHOOK;
      if (!url || !expected) return "unverified";
      const sub = subscriptions.find((s) => s.url === url);
      if (
        !sub ||
        subscriptions.length !== 1 ||
        (sub.update_types?.length &&
          !["message_created", "message_callback", "bot_started"].every((t) => sub.update_types.includes(t)))
      )
        return "webhook";
      return "ok";
    }
    const { groupToken, groupId, secretKey } = config.vk;
    if (!groupToken) return "unknown";
    if (!groupId || !secretKey) return "unverified";
    async function vk(method: string, params: Record<string, string>) {
      const data = await request("vk","https://api.vk.com/method/groups." + method, {
        method: "POST",
        body: new URLSearchParams({ v: "5.199", access_token: groupToken!, ...params }),
      });
      if (data.error) {
        const code = data.error.error_code;
        throw [5, 27, 28].includes(code) ? 401 : code === 6 ? 429 : [7, 15].includes(code) ? 403 : 500;
      }
      return data.response;
    }
    // Without group_id VK resolves the group owning the community token.
    const group = await vk("getById", {});
    if (!Number.isSafeInteger(group?.groups?.[0]?.id)) return "error";
    if (group.groups[0].id !== groupId) return "identity";
    const servers = await vk("getCallbackServers", { group_id: String(groupId) });
    if (!Array.isArray(servers?.items)) return "error";
    if (!process.env.SHIELD_VK_WEBHOOK) return "unverified";
    const server = servers?.items?.find((s: any) => s.url === process.env.SHIELD_VK_WEBHOOK);
    return server?.status === "ok" && safeEqual(server.secret_key, secretKey) ? "ok" : "webhook";
  } catch (err) {
    return err === 401
      ? "unauthorized"
      : err === 403
        ? "forbidden"
        : err === 429
          ? "limited"
          : typeof err === "number"
            ? "error"
            : "network";
  }
}
