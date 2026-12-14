const API_BASE = import.meta.env.VITE_API_BASE_URL;

if(import.meta.env.VITE_DATA_POLICY==="RU_STRICT"){
  const url=new URL(API_BASE,location.origin);
  if(url.protocol!=="https:" || url.username || url.password ||
     ![location.origin,"https://lavie-massage.ru","https://api.lavie-massage.ru"].includes(url.origin)){
    throw Error("Адрес API не допущен");
  }
}
const ACCESS_KEY = "sg_access_token";
const REFRESH_KEY = "sg_refresh_token";

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

export function setTokens(access: string, refresh?: string): void {
  localStorage.setItem(ACCESS_KEY, access);
  if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

async function rawRequest<T>(path: string, options: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {...options,redirect:"error"});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error ?? "Request failed", res.status, data.code);
  }
  return data as T;
}

async function tryRefresh(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  try {
    const data = await rawRequest<{ access_token: string }>("/admin/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    setTokens(data.access_token);
    return true;
  } catch {
    clearTokens();
    return false;
  }
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
  retry = true
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getAccessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body) headers["Content-Type"] = "application/json";

  const res = await fetch(API_BASE + path, {
    method: options.method ?? "GET", redirect:"error",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && retry && path !== "/admin/login") {
    const refreshed = await tryRefresh();
    if (refreshed) return request<T>(path, options, false);
    clearTokens();
    window.location.href = "/login";
  }

  const data = await res.json().catch(() => ({}));
  // Слабый/учебный пароль: сервер пускает только к смене пароля — ведём в «Безопасность»
  if (res.status === 403 && data.code === "PASSWORD_CHANGE_REQUIRED" && window.location.pathname !== "/security") {
    window.location.href = "/security";
  }
  if (!res.ok) {
    throw new ApiError(data.error ?? "Request failed", res.status, data.code);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: "POST", body }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};

/** Возвращает true, если пароль слабый и его нужно сменить до работы в админке. */
export async function login(loginName: string, password: string, totpCode?: string): Promise<boolean> {
  const data = await rawRequest<{ access_token: string; refresh_token: string; must_change_password?: boolean }>("/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: loginName, password, totp_code: totpCode || undefined }),
  });
  setTokens(data.access_token, data.refresh_token);
  return data.must_change_password === true;
}

// Выход на сервере отзывает все сессии администратора; токены на клиенте удаляются в любом случае.
export async function logout() {
  const token = getAccessToken();
  clearTokens();
  if (!token) return;
  await fetch(API_BASE + "/admin/logout", { redirect:"error", method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(
    () => undefined
  );
}
