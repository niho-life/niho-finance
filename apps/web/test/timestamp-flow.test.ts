/**
 * Sending photos to the timestamp service and taking the certificates back (13-documents §4.3),
 * with the database replaced and a test authority in place of the accredited one.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as Db from "@niho-finance/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Storage from "@niho-finance/storage";
import type { TimestampTrust } from "@/lib/timestamp/anchors";
import { createLocalDocumentStorage, type LocalDocumentStorage } from "@niho-finance/storage/local";
import type { MailMessage, MailResult } from "@/lib/mail";
import { createTestAuthority } from "./support/timestamp-fixture";

const state = vi.hoisted(
  (): {
    trust: TimestampTrust[];
    storage: unknown;
    documents: { id: string; sha256: string }[];
    waiting: Db.TimestampFile[];
    quota: number;
    sends: [string, string][];
    certificates: { documentId: string; sha256: string; result: Db.TimestampResult }[];
    imported: number;
    senders: Awaited<ReturnType<typeof Db.mailSenderRows>>;
  } => ({
    trust: [],
    storage: null,
    documents: [],
    waiting: [],
    quota: 0,
    sends: [],
    certificates: [],
    imported: 0,
    senders: [],
  }),
);

vi.mock("@/lib/timestamp/anchors", () => ({
  get TIMESTAMP_TRUST() {
    return state.trust;
  },
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  mailSenderRows: () => Promise.resolve(state.senders),
  getBranding: () => ({ name: "NIHO Office" }),
  listStagedFiles: () => Promise.resolve([]),
  listTimestampWaiting: () => Promise.resolve([...state.waiting]),
  claimTimestampRequest: (_db: unknown, documentId: string) => {
    const file = state.waiting.find((item) => item.documentId === documentId)!;
    if (state.quota <= 0) return Promise.resolve({ claimed: false, reason: "quota" });
    state.quota--;
    return Promise.resolve({ claimed: true, id: `request-${documentId}`, file });
  },
  recordTimestampSend: (_db: unknown, id: string, outcome: string) => {
    state.sends.push([id, outcome]);
    return Promise.resolve();
  },
  findTimestampedDocuments: (_db: unknown, hashes: string[]) =>
    Promise.resolve(state.documents.filter((document) => hashes.includes(document.sha256))),
  recordTimestampCertificate: (
    _db: unknown,
    documentId: string,
    certificate: { sha256: string },
    result: Db.TimestampResult,
  ) => {
    state.certificates.push({ documentId, sha256: certificate.sha256, result });
    return Promise.resolve("recorded");
  },
}));
vi.mock("@niho-finance/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof Storage>()),
  getDocumentStorage: () => state.storage,
  getEvidenceStorages: () => ({ kept: state.storage, staging: null, documents: state.storage }),
}));
vi.mock("@/lib/evidence-mail/import", () => ({
  importEvidenceEmail: () => {
    state.imported++;
    return Promise.resolve({ id: "mail", readAsMessage: false, attachments: [], statements: [] });
  },
}));

const { sha256Hex } = await import("@niho-finance/storage/save");
const { requestTimestamp, requestWaitingTimestamps } = await import("@/lib/timestamp/request");
const { takeTimestampMail } = await import("@/lib/timestamp/receive");
const { timestampConfig } = await import("@/lib/timestamp/config");
const { evidenceStagingJob } = await import("@/lib/jobs/evidence-staging");
const { importEvidenceMailInbox } = await import("@/lib/evidence-mail/inbox");
const { appEnv } = await import("@/lib/env");

const SERVICE = "stamp@tsa.example.com";
const config = { address: SERVICE, from: "2026-01-01" as const, monthlyLimit: 5 };
const prisma = {} as Db.PrismaClient;
const actor = "system";

let authority: ReturnType<typeof createTestAuthority>;
let root: string;
let storage: LocalDocumentStorage;
const photo = new TextEncoder().encode("a fictional receipt photo");
let certificate: Buffer;

beforeAll(async () => {
  authority = createTestAuthority();
  certificate = await authority.certificate(photo);
}, 60_000);
afterAll(() => authority.close());

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "niho-finance-timestamp-"));
  storage = createLocalDocumentStorage({ rootDir: root, secret: "test-upload-secret" });
  Object.assign(state, {
    trust: [authority.trust],
    storage,
    documents: [{ id: "document-1", sha256: sha256Hex(photo) }],
    waiting: [],
    quota: 5,
    sends: [],
    certificates: [],
    imported: 0,
    senders: [],
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

async function waitingPhoto(number: number, bytes: Uint8Array = photo) {
  const file: Db.TimestampFile = {
    documentId: `document-${number}`,
    storageKey: `documents/2026/12/photo-${number}.jpg`,
    sha256: sha256Hex(bytes),
    mime: "image/jpeg",
    uploadedAt: new Date("2026-12-26T15:30:00Z"),
  };
  await storage.write(file.storageKey, bytes, file.mime);
  state.waiting.push(file);
  return file;
}

function sender(answer: MailResult = { ok: true, transport: "smtp", messageId: null }) {
  const sent: MailMessage[] = [];
  return {
    sent,
    send: (message: MailMessage) => {
      sent.push(message);
      return Promise.resolve(answer);
    },
  };
}

function mail(from: string, attachments: { name: string; type: string; bytes: Uint8Array }[]) {
  const parts = attachments.map(
    ({ name, type, bytes }) =>
      `--part\r\nContent-Type: ${type}\r\nContent-Disposition: attachment; filename="${name}"\r\n` +
      `Content-Transfer-Encoding: base64\r\n\r\n${Buffer.from(bytes).toString("base64")}\r\n`,
  );
  return new TextEncoder().encode(
    `From: ${from}\r\nTo: books@example.org\r\nSubject: certificate\r\nMessage-ID: <1@example.com>\r\n` +
      `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="part"\r\n\r\n` +
      `--part\r\nContent-Type: text/plain\r\n\r\nhello\r\n${parts.join("")}--part--\r\n`,
  );
}

const pdfPart = (bytes: Uint8Array) => ({
  name: "certificate.pdf",
  type: "application/pdf",
  bytes,
});
const take = (raw: Uint8Array, channel: "automatic" | "manual" = "automatic") =>
  takeTimestampMail(prisma, storage, raw, channel, { config, actor });

describe("タイムスタンプの依頼", () => {
  it("sends one photo with a name of its own day, and records it", async () => {
    const file = await waitingPhoto(1);
    const { sent, send } = sender();
    await expect(requestTimestamp(prisma, file.documentId, { config, actor, send })).resolves.toBe(
      "sent",
    );
    expect(sent).toEqual([
      expect.objectContaining({
        to: [SERVICE],
        subject: "タイムスタンプの依頼",
        trackDelivery: true,
        attachments: [
          { filename: "receipt-20261227.jpg", content: Buffer.from(photo), contentType: file.mime },
        ],
      }),
    ]);
    expect(state.sends).toEqual([["request-document-1", "sent"]]);
  });

  it.each([
    ["smtp_unknown", "unknown"],
    ["smtp_rejected", "failed"],
    ["before_smtp", "failed"],
  ] as const)("records a %s failure as %s", async (deliveryFailure, outcome) => {
    const file = await waitingPhoto(1);
    const { send } = sender({ ok: false, error: "no", deliveryFailure });
    await expect(requestTimestamp(prisma, file.documentId, { config, actor, send })).resolves.toBe(
      outcome,
    );
    expect(state.sends).toEqual([["request-document-1", outcome]]);
  });

  it("does not send a photo that changed in storage", async () => {
    const file = await waitingPhoto(1);
    file.sha256 = "0".repeat(64);
    const { sent, send } = sender();
    await expect(
      requestTimestamp(prisma, file.documentId, { config, actor, send }),
    ).rejects.toThrow("changed");
    expect(sent).toEqual([]);
    expect(state.sends).toEqual([["request-document-1", "failed"]]);
  });

  it("stops at the allowance and at the first mail that fails", async () => {
    for (const number of [1, 2, 3]) await waitingPhoto(number, Buffer.from(`photo ${number}`));
    state.quota = 2;
    const ok = sender();
    await expect(
      requestWaitingTimestamps(prisma, { config, actor, send: ok.send }),
    ).resolves.toEqual({ sent: 2, failed: 0 });

    state.quota = 3;
    const broken = sender({ ok: false, error: "no", deliveryFailure: "smtp_rejected" });
    await expect(
      requestWaitingTimestamps(prisma, { config, actor, send: broken.send }),
    ).resolves.toEqual({ sent: 0, failed: 1 });
    expect(broken.sent).toHaveLength(1);
  });

  it("keeps the photos waiting while the sender is stopped", async () => {
    await waitingPhoto(1);
    state.senders = [
      { purpose: "customer", status: "active", stoppedAt: new Date(), stopReason: "auth" },
    ] as typeof state.senders;
    const { sent, send } = sender();
    await expect(requestWaitingTimestamps(prisma, { config, actor, send })).resolves.toEqual({
      sent: 0,
      failed: 0,
    });
    expect(sent).toEqual([]);
    expect(state.sends).toEqual([]);
  });

  it("is off unless both the address and the day are set", async () => {
    expect(timestampConfig()).toBeNull();
    vi.stubEnv("NIHO_FINANCE_TIMESTAMP_ADDRESS", "Stamp@TSA.example.com");
    expect(timestampConfig()).toBeNull();
    await waitingPhoto(1);
    await expect(
      evidenceStagingJob({ prisma, today: "2026-12-27", startedAt: new Date() }),
    ).resolves.toEqual({ skipped: true });
    expect(state.sends).toEqual([]);

    vi.stubEnv("NIHO_FINANCE_TIMESTAMP_FROM", "2027-01-01");
    expect(timestampConfig()).toEqual({ address: SERVICE, from: "2027-01-01", monthlyLimit: 5 });
    vi.stubEnv("NIHO_FINANCE_TIMESTAMP_MONTHLY_LIMIT", "15");
    expect(timestampConfig()?.monthlyLimit).toBe(15);
    expect(appEnv().NIHO_FINANCE_MAIL).toBeUndefined();
    await expect(
      evidenceStagingJob({ prisma, today: "2026-12-27", startedAt: new Date() }),
    ).resolves.toEqual({ skipped: true, timestampsSent: 1, timestampsFailed: 0 });
  });
});

describe("タイムスタンプの受け取り", () => {
  it("keeps a certificate from the service and verifies it", async () => {
    await expect(take(mail(SERVICE, [pdfPart(certificate)]))).resolves.toEqual({
      certificates: 1,
    });
    expect(state.certificates).toEqual([
      {
        documentId: "document-1",
        sha256: sha256Hex(certificate),
        result: expect.objectContaining({ verified: true }) as unknown,
      },
    ]);
    expect(sha256Hex(await storage.read(`documents/timestamp/${sha256Hex(certificate)}.pdf`))).toBe(
      sha256Hex(certificate),
    );
    // The same mail again changes nothing in storage.
    await expect(take(mail(SERVICE, [pdfPart(certificate)]))).resolves.toEqual({
      certificates: 1,
    });
  });

  it("records a certificate that does not verify as such", async () => {
    state.trust = [{ ...authority.trust, subjects: [["O=Another Service"]] }];
    await take(mail(SERVICE, [pdfPart(certificate)]));
    expect(state.certificates[0]?.result).toEqual({
      verified: false,
      problem: "認定事業者のタイムスタンプとして確認できません",
    });
  });

  it("takes one that a person forwards, inline or as an attachment", async () => {
    const person = "owner@example.org";
    await expect(take(mail(person, [pdfPart(certificate)]), "manual")).resolves.toEqual({
      certificates: 1,
    });
    const wrapped = mail(person, [
      {
        name: "original.eml",
        type: "message/rfc822",
        bytes: mail(SERVICE, [pdfPart(certificate)]),
      },
    ]);
    await expect(take(wrapped, "manual")).resolves.toEqual({ certificates: 1 });
  });

  it("does not turn the service's other mails into evidence", async () => {
    await expect(
      take(mail(SERVICE, [{ name: "guide.pdf", type: "application/pdf", bytes: photo }])),
    ).resolves.toEqual({ certificates: 0 });
    expect(state.certificates).toEqual([]);
  });

  it("leaves every other mail to the evidence import", async () => {
    await expect(
      take(mail("seller@example.net", [pdfPart(Buffer.from("%PDF-1.7 a fictional invoice"))])),
    ).resolves.toBeNull();
    // A time-stamped PDF of a file that is not ours is somebody else's document.
    state.documents = [];
    await expect(take(mail("seller@example.net", [pdfPart(certificate)]))).resolves.toBeNull();
  });

  it("routes the inbox by the setting", async () => {
    const raw = mail(SERVICE, [pdfPart(certificate)]);
    const id = sha256Hex(raw);
    vi.stubEnv("NIHO_FINANCE_EVIDENCE_MAIL_URL", "https://mail.example.com");
    vi.stubEnv("NIHO_FINANCE_EVIDENCE_MAIL_TOKEN", "test-token");
    vi.stubGlobal("fetch", (url: string, init?: { method?: string }) => {
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([id]));
      if (init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(
        new Response(Buffer.from(raw), { headers: { "x-evidence-mail-channel": "automatic" } }),
      );
    });
    const context = { prisma, today: "2026-12-27", startedAt: new Date() } as const;

    await expect(importEvidenceMailInbox(context)).resolves.toEqual({ received: 1, failed: 0 });
    expect([state.imported, state.certificates.length]).toEqual([1, 0]);

    vi.stubEnv("NIHO_FINANCE_TIMESTAMP_ADDRESS", SERVICE);
    vi.stubEnv("NIHO_FINANCE_TIMESTAMP_FROM", "2026-01-01");
    await expect(importEvidenceMailInbox(context)).resolves.toEqual({ received: 1, failed: 0 });
    expect([state.imported, state.certificates.length]).toEqual([1, 1]);
  });
});
