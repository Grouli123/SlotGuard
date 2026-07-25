import jwt, { SignOptions } from "jsonwebtoken";
import { config } from "../config";

export interface AdminTokenPayload {
  sub: number;
  login: string;
  role: string;
}

export function signAccessToken(payload: AdminTokenPayload): string {
  const options: SignOptions = { expiresIn: config.jwtAccessTtl as SignOptions["expiresIn"] };
  return jwt.sign(payload, config.jwtSecret, options);
}

export function signRefreshToken(payload: AdminTokenPayload): string {
  const options: SignOptions = { expiresIn: config.jwtRefreshTtl as SignOptions["expiresIn"] };
  return jwt.sign({ ...payload, type: "refresh" }, config.jwtSecret, options);
}

export function verifyToken(token: string): AdminTokenPayload {
  const decoded = jwt.verify(token, config.jwtSecret);
  return decoded as unknown as AdminTokenPayload;
}
