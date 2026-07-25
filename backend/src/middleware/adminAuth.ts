import { NextFunction, Request, Response } from "express";
import { HttpError } from "../lib/httpError";
import { verifyToken } from "../lib/jwt";

export function adminAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header("Authorization");
  if (!header?.startsWith("Bearer ")) {
    throw new HttpError(401, "Missing bearer token");
  }
  const token = header.slice("Bearer ".length);
  try {
    const payload = verifyToken(token);
    req.admin = { id: payload.sub, login: payload.login, role: payload.role };
    next();
  } catch {
    throw new HttpError(401, "Invalid or expired token");
  }
}
