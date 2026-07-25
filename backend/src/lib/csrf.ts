import jwt, { SignOptions } from "jsonwebtoken";
import { config } from "../config";

const PURPOSE = "booking_form";
const TTL = "5m";

export function issueCsrfToken(): string {
  const options: SignOptions = { expiresIn: TTL as SignOptions["expiresIn"] };
  return jwt.sign({ purpose: PURPOSE }, config.csrfSecret, options);
}

export function verifyCsrfToken(token: string): boolean {
  try {
    const decoded = jwt.verify(token, config.csrfSecret) as { purpose?: string };
    return decoded.purpose === PURPOSE;
  } catch {
    return false;
  }
}
