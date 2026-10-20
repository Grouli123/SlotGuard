import jwt, { SignOptions, VerifyOptions } from "jsonwebtoken";
import { config } from "../config";

export interface AdminTokenPayload {
  sub: number;
  login: string;
  role: string;
  // admins.token_version на момент выдачи: если версия в БД выросла, токен отозван.
  ver: number;
}

// Все токены админки подписываются одним алгоритмом и несут тип (typ) и аудиторию (aud).
// Без этих проверок любой JWT, подписанный тем же секретом (например, CSRF-токен формы
// записи, который выдаётся анонимно), принимался бы как токен доступа к админ-панели.
const ALGORITHM = "HS256" as const;
const ISSUER = "slotguard";
const AUDIENCE = "slotguard-admin";

type TokenType = "access" | "refresh";

function sign(payload: AdminTokenPayload, type: TokenType, expiresIn: string): string {
  const options: SignOptions = {
    algorithm: ALGORITHM,
    expiresIn: expiresIn as SignOptions["expiresIn"],
    issuer: ISSUER,
    audience: AUDIENCE,
    subject: String(payload.sub),
  };
  return jwt.sign({ login: payload.login, role: payload.role, ver: payload.ver, typ: type }, config.jwtSecret, options);
}

export function signAccessToken(payload: AdminTokenPayload): string {
  return sign(payload, "access", config.jwtAccessTtl);
}

export function signRefreshToken(payload: AdminTokenPayload): string {
  return sign(payload, "refresh", config.jwtRefreshTtl);
}

/** Проверяет подпись, срок, издателя, аудиторию и тип токена; бросает ошибку при любом несоответствии. */
export function verifyToken(token: string, expectedType: TokenType): AdminTokenPayload {
  const options: VerifyOptions = { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE };
  const decoded = jwt.verify(token, config.jwtSecret, options);
  if (typeof decoded !== "object" || decoded === null) throw new Error("Malformed token");

  const { typ, sub, login, role, ver } = decoded as Record<string, unknown>;
  const id = Number(sub);
  if (
    typ !== expectedType ||
    !Number.isInteger(id) ||
    id <= 0 ||
    typeof login !== "string" ||
    typeof role !== "string" ||
    typeof ver !== "number"
  ) {
    throw new Error("Wrong token type or payload");
  }
  return { sub: id, login, role, ver };
}
