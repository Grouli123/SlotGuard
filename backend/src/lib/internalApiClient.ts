import {transport} from "../shield/policy";
import { config } from "../config";

export class ApiClientError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

/**
 * Тонкий HTTP-клиент к собственному REST API backend'а — используется ботами-адаптерами
 * (Telegram/VK/MAX), которые по архитектуре ТЗ обращаются к системе через тот же API,
 * что и остальные каналы, а не напрямую к сервисному слою.
 */
export function createApiClient(channel: string) {
  const apiKey = config.channelApiKeysByName.get(channel);
  if (!apiKey) {
    throw new Error(`No API key configured for channel "${channel}" (see CHANNEL_API_KEYS)`);
  }

  async function request<T>(path: string, options?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<T> {
    const headers: Record<string, string> = {
      "X-Api-Key": apiKey as string,
      ...(options?.body ? { "Content-Type": "application/json" } : {}),
      ...(options?.headers ?? {}),
    };

    const res = await transport("internal")(config.internalApiBaseUrl + path, {
      method: options?.method ?? "GET",
      headers,
      body: options?.body ? JSON.stringify(options.body) : undefined,
    } as RequestInit);

    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok) {
      throw new ApiClientError(data.error ?? "Request failed", res.status, data.code);
    }
    return data as T;
  }

  return {
    get: <T>(path: string) => request<T>(path),
    post: <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
      request<T>(path, { method: "POST", body, headers }),
  };
}
