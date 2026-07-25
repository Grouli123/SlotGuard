import { config } from "../config";
import { Option } from "../services/bookingConversation";

const VK_API_VERSION = "5.199";

interface VkKeyboardButton {
  action: { type: "text"; label: string; payload: string };
  color?: "primary" | "secondary" | "negative" | "positive";
}

function toVkButton(o: Option): VkKeyboardButton {
  return {
    action: { type: "text", label: o.label.slice(0, 40), payload: JSON.stringify({ v: o.value }) },
    color: "secondary",
  };
}

function buildKeyboard(opts: { options?: Option[]; columns?: number; rows?: Option[][] }): object {
  const rows: VkKeyboardButton[][] = opts.rows
    ? opts.rows.map((row) => row.map(toVkButton))
    : chunk(opts.options ?? [], opts.columns ?? 1).map((row) => row.map(toVkButton));
  return { one_time: false, inline: false, buttons: rows };
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

const EMPTY_KEYBOARD = { one_time: false, buttons: [] };

export async function vkSendMessage(
  userId: number,
  text: string,
  opts?: { options?: Option[]; columns?: number; rows?: Option[][]; clearKeyboard?: boolean }
): Promise<void> {
  if (!config.vk.groupToken) return;

  const params = new URLSearchParams({
    access_token: config.vk.groupToken,
    v: VK_API_VERSION,
    peer_id: String(userId),
    random_id: String(Math.floor(Math.random() * 2 ** 31)),
    message: text,
  });

  if (opts?.rows?.length || opts?.options?.length) {
    params.set("keyboard", JSON.stringify(buildKeyboard(opts)));
  } else if (opts?.clearKeyboard) {
    params.set("keyboard", JSON.stringify(EMPTY_KEYBOARD));
  }

  const res = await fetch(`https://api.vk.com/method/messages.send?${params.toString()}`, {
    method: "POST",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: { error_msg?: string } };
  if (data.error) {
    console.error("VK messages.send failed:", data.error.error_msg ?? data.error);
  }
}
