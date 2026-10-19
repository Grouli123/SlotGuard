import jwt, { SignOptions } from "jsonwebtoken";
import { config } from "../config";

const PURPOSE = "booking_form";
const TTL = "5m";
const ALGORITHM = "HS256" as const;
const AUDIENCE = "slotguard-booking-form";

// Подписывается отдельным секретом (config.csrfSecret никогда не равен JWT_SECRET — см. config.ts)
// и с собственной аудиторией: даже при утечке токен формы нельзя использовать как токен админки.
export function issueCsrfToken(): string {
  const options: SignOptions = { expiresIn: TTL as SignOptions["expiresIn"], algorithm: ALGORITHM, audience: AUDIENCE };
  return jwt.sign({ purpose: PURPOSE }, config.csrfSecret, options);
}

export function verifyCsrfToken(token: string): boolean {
  try {
    const decoded = jwt.verify(token, config.csrfSecret, { algorithms: [ALGORITHM], audience: AUDIENCE }) as {
      purpose?: string;
    };
    return decoded.purpose === PURPOSE;
  } catch {
    return false;
  }
}
