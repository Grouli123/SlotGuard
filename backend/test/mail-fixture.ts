import { createServer } from "node:tls";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

export async function mailbox(t: any) {
  const dir = mkdtempSync(join(tmpdir(), "sg-smtp-"));
  const key = join(dir, "key"),
    cert = join(dir, "cert");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const pem = readFileSync(cert, "utf8"),
    previous = getCACertificates();
  const box = {
    fail: false,
    messages: [] as string[],
    recipients: [] as string[],
    trust: (ok: boolean) => setDefaultCACertificates(ok ? [...previous, pem] : previous),
  };
  const server = createServer({ key: readFileSync(key), cert: pem }, (socket) => {
    socket.on("error", () => {});
    socket.write("220 localhost ESMTP\r\n");
    let buf = "",
      data = false,
      body = "";
    socket.on("data", (chunk) => {
      buf += chunk;
      while (buf.includes("\r\n")) {
        const end = buf.indexOf("\r\n"),
          line = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (data && line !== ".") {
          body += line + "\n";
          continue;
        }
        let code = "250 OK";
        if (data) {
          box.messages.push(body);
          data = false;
        } else if (line.startsWith("EHLO")) code = "250-localhost\r\n250 AUTH PLAIN";
        else if (line.startsWith("AUTH")) code = box.fail ? "535 denied" : "235 OK";
        else if (line.startsWith("RCPT")) box.recipients.push(line);
        else if (line === "DATA") {
          data = true;
          code = "354 send";
        }
        socket.write(code + "\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  process.env.NODE_EXTRA_CA_CERTS = cert;
  t.after(() => {
    delete process.env.NODE_EXTRA_CA_CERTS;
    rmSync(dir, { recursive: true });
  });
  box.trust(true);
  const env = {
    RU_APPROVED: "smtp",
    SHIELD_SMTP_ENABLED: "true",
    SHIELD_SMTP_SECURE: "true",
    SHIELD_SMTP_HOST: "localhost",
    SHIELD_SMTP_APPROVED_HOST: "localhost",
    SHIELD_SMTP_APPROVED_DOMAINS: "example.invalid",
    SHIELD_SMTP_PORT: String((server.address() as AddressInfo).port),
    SHIELD_SMTP_FROM: "bot@example.invalid",
    SHIELD_SMTP_TO: "ops@example.invalid",
    SHIELD_SMTP_USER: "test",
    SHIELD_SMTP_PASSWORD: "synthetic",
  };
  const saved = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    server.close();
    box.trust(false);
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  return box;
}
