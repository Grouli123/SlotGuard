import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// CSP для боевой сборки админки: производственная сессия использует HttpOnly cookie, поэтому чужой скрипт
// (XSS, подключённая сторонняя библиотека) не должен ни запуститься, ни отправить их наружу.
// Только в build: dev-сервер Vite вставляет встроенные скрипты (горячая перезагрузка).
function adminCsp(apiBase: string): Plugin {
  let apiOrigin = "";
  try {
    apiOrigin = new URL(apiBase).origin;
  } catch {
    // относительный адрес API — тот же домен, хватает 'self'
  }
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${apiOrigin ? " " + apiOrigin : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  return {
    name: "admin-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: csp }, injectTo: "head-prepend" },
      { tag: "meta", attrs: { name: "referrer", content: "no-referrer" }, injectTo: "head-prepend" },
    ],
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react(), adminCsp(env.VITE_API_BASE_URL ?? "")],
    server: { port: 5173 },
    build: { sourcemap: false },
  };
});
