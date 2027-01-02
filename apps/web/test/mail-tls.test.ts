import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Socket } from "node:net";
import * as tls from "node:tls";
import { createTransport } from "nodemailer";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { deliverSmtp, smtpOptions } from "../lib/mail/smtp";
import { classifyMailFailure, mailFailureText } from "../lib/mail/failure";

const name = "smtp.example.com";
const password = "fictional-secret";
const encoded = Buffer.from(password).toString("base64");
let certificate: tls.TlsOptions;
const original = tls.getCACertificates?.();
beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "smtp-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "key",
        "-out",
        "cert",
        "-subj",
        "/CN=" + name,
        "-days",
        "1",
      ],
      { cwd: dir, stdio: "pipe" },
    );
    certificate = { key: readFileSync(join(dir, "key")), cert: readFileSync(join(dir, "cert")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
afterAll(() => {
  if (original) tls.setDefaultCACertificates(original);
});

it.each(["certificate", "name", "tls", "auth", "limit", "sender", "sent"])(
  "TLS SMTP %s",
  async (scenario) => {
    if (!original) throw new Error("Node 22.19+ required");
    tls.setDefaultCACertificates(
      scenario === "certificate" ? original : [certificate.cert as Buffer],
    );
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const sockets = new Set<Socket>();
    const hello = (socket: Socket) => {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.write("220 SMTP\r\n");
      let data = false;
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        while (buffer.includes("\r\n")) {
          const end = buffer.indexOf("\r\n");
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (data && line !== ".") continue;
          if (line === ".") data = false;
          if (line.startsWith("EHLO")) socket.write("250-SMTP\r\n250 AUTH PLAIN\r\n");
          else if (line === "STARTTLS") socket.write("502 Unavailable\r\n");
          else if (line.startsWith("AUTH"))
            socket.write(
              scenario === "auth"
                ? "535 5.7.8 " + password + " " + encoded + "\r\n"
                : "235 Accepted\r\n",
            );
          else if (line.startsWith("MAIL FROM") && scenario === "sender")
            socket.write("550 5.7.1 " + password + "\r\n");
          else if (line === "DATA") {
            data = true;
            socket.write("354 Continue\r\n");
          } else if (line === "." && scenario === "limit")
            socket.write("550 5.4.5 " + encoded + "\r\n");
          else if (line === "QUIT") socket.end("221 Bye\r\n");
          else socket.write("250 Accepted\r\n");
        }
      });
    };
    const server = scenario === "tls" ? createServer(hello) : tls.createServer(certificate, hello);
    try {
      await new Promise<void>((resolve, reject) =>
        server.once("error", reject).listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("SMTP test address");
      const settings = {
        host: scenario === "name" ? "wrong.example.com" : name,
        port: scenario === "tls" ? 587 : 465,
        user: "user",
        password,
        managed: true,
      };
      // Test the same pinned transport after address validation. Loopback is rejected by the separate DNS tests.
      const options = smtpOptions(settings, "127.0.0.1");
      const transport = createTransport({ ...options, port: address.port });
      const result = await deliverSmtp(transport, settings, {
        from: "sender@example.com",
        to: ["owner@example.com"],
        subject: "test",
        text: "body",
        attachments: [],
      }).then(
        () => ({ category: "sent" }),
        (error: unknown) => {
          const category = classifyMailFailure(error);
          return {
            category,
            message: mailFailureText(category, "smtp"),
            exception: String(error),
            error,
          };
        },
      );
      expect(result.category).toBe(scenario === "name" ? "certificate" : scenario);
      const recorded = JSON.stringify([result, logs.mock.calls]);
      expect(recorded.includes(password) || recorded.includes(encoded)).toBe(false);
    } finally {
      logs.mockRestore();
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  },
);
