import { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config";
import { HttpError } from "./httpError";

const host = "admin.lavie-massage.ru";
const cookie = "__Host-sg";
const audience = "slotguard-browser-v1";
export const browser = (req: Request) =>
  config.nodeEnv !== "development" ||
  !!req.header("Origin") ||
  !!req.header("X-SlotGuard") ||
  !!req.header("Cookie");
export function boundary(req: Request, res: Response, next: NextFunction) {
  res.set("Cache-Control", "no-store");
  if (!browser(req)) return next();
  const origin = req.header("Origin");
  const dev = config.nodeEnv === "development" && ["127.0.0.1", "localhost"].includes(req.hostname);
  if (!dev && (!req.secure || req.header("host") !== host)) return res.sendStatus(403);
  if (
    req.header("X-SlotGuard") !== "admin" ||
    ((origin || !["GET", "HEAD"].includes(req.method)) &&
      !(dev
        ? config.corsOrigins.includes(origin || "") || origin === "http://" + req.header("host")
        : origin === "https://" + host))
  )
    return res.sendStatus(403);
  next();
}
const options = { httpOnly: true, secure: true, sameSite: "strict" as const, path: "/" };
export const clearSession = (res: Response) => res.clearCookie(cookie, options);
export function createSession(res: Response, admin: { id: number; tokenVersion: number }) {
  const token = jwt.sign({ ver: admin.tokenVersion }, config.jwtSecret, {
    algorithm: "HS256",
    audience,
    issuer: "slotguard",
    subject: String(admin.id),
    jwtid: randomUUID(),
    expiresIn: "4h",
  });
  res.cookie(cookie, token, { ...options, maxAge: 14400000 });
  return { authenticated: true };
}
export function readSession(req: Request) {
  const tokens = (req.header("cookie") || "")
    .split(";")
    .map((x) => x.trim())
    .filter((x) => x.startsWith(cookie + "="));
  if (tokens.length !== 1) throw new HttpError(401, "Session required");
  const token = jwt.verify(tokens[0].slice(cookie.length + 1), config.jwtSecret, {
    algorithms: ["HS256"],
    issuer: "slotguard",
    audience,
  });
  if (
    typeof token === "string" ||
    !Number.isSafeInteger(Number(token.sub)) ||
    !Number.isInteger(token.ver) ||
    !token.jti
  )
    throw Error();
  return { sub: Number(token.sub), ver: token.ver };
}
