const API_BASE = import.meta.env.PROD ? "/api" : import.meta.env.VITE_API_BASE_URL;
try {
  localStorage.removeItem("sg_access_token");
  localStorage.removeItem("sg_refresh_token");
} catch {
  /* blocked storage */
}
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { "X-SlotGuard": "admin" };
  if (options.body) headers["Content-Type"] = "application/json";

  const res = await fetch(API_BASE + path, {
    credentials: "include",
    method: options.method ?? "GET",
    redirect: "error",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && !["/admin/session", "/admin/login", "/admin/logout"].includes(path))
    window.location.replace("/login");
  const data = await res.json().catch(() => ({}));
  // Слабый/учебный пароль: сервер пускает только к смене пароля — ведём в «Безопасность»
  if (
    res.status === 403 &&
    data.code === "PASSWORD_CHANGE_REQUIRED" &&
    window.location.pathname !== "/security"
  ) {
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
  const data = await api.post<{ must_change_password?: boolean }>("/admin/login", {
    login: loginName,
    password,
    totp_code: totpCode || undefined,
  });
  return data.must_change_password === true;
}
export async function logout() {
  await api.post("/admin/logout");
}
