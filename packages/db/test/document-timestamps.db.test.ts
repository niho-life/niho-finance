// Requires features: books
import { randomBytes } from "node:crypto";
import type { CalendarDate } from "@niho-finance/ledger";
import type { PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimTimestampRequest,
  countTimestampRequests,
  createWallet,
  exportBackupSnapshot,
  getDocumentTimestamp,
  listTimestampAttention,
  listTimestampWaiting,
  loadActionCenter,
  newId,
  postSimpleEntryWithDocument,
  recordTimestampCertificate,
  recordTimestampCheck,
  recordTimestampSend,
  registerDocument,
  voidDocument,
  type DocumentRegisterInput,
  type TimestampResult,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const actor = "timestamp-tester@example.com";
const DAY = "2360-05-10" as const;
const FROM = "2020-01-01" as CalendarDate;
const HOUR = 3_600_000;
const DAYS = 24 * HOUR;

/** A moment of its own, so that one test's requests are outside another's 31 days. */
const moment = (year: number) => new Date(Date.UTC(year, 0, 15));

describe.skipIf(!hasTestDatabase)("タイムスタンプ (13 §4.3)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  let cash: { id: string };

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    await createFiscalYear(prisma, { no: 960, startDate: "2360-04-01", endDate: "2361-03-31" });
    cash = await createWallet(prisma, { name: `時刻印試験${newId()}`, kind: "cash" }, { actor });
  });
  // Other tests of the shared database take the first active account they find.
  afterAll(async () => {
    await prisma.wallet.updateMany({ where: { id: cash.id }, data: { isActive: false } });
    await prisma.documentTimestamp.deleteMany({});
  });

  async function photo(overrides: Partial<DocumentRegisterInput> = {}) {
    const result = await registerDocument(
      prisma,
      {
        storageKey: `documents/2360/05/${newId()}.jpg`,
        sha256: randomBytes(32).toString("hex"),
        mime: "image/jpeg",
        byteSize: 1_234,
        originalName: "photo.jpg",
        source: "camera",
        kind: "receipt",
        ...overrides,
      },
      { actor },
    );
    return result.document;
  }

  async function used(overrides: Partial<DocumentRegisterInput> = {}) {
    const document = await photo(overrides);
    await postSimpleEntryWithDocument(
      prisma,
      {
        type: "expense",
        entryDate: DAY,
        description: "架空の消耗品",
        counterpart: `wallet:${cash.id}`,
        accountId: refs.account("5320"),
        amount: "1200",
        taxCategoryCode: "purchase_10",
        segmentId: refs.segment("corporate"),
      },
      document.id,
      { actor },
    );
    return document;
  }

  const claim = (documentId: string, now: Date, more: { again?: boolean; limit?: number } = {}) =>
    claimTimestampRequest(prisma, documentId, {
      from: FROM,
      monthlyLimit: more.limit ?? 100,
      actor,
      now,
      again: more.again ?? false,
    });

  async function claimed(documentId: string, now: Date, more: { again?: boolean } = {}) {
    const result = await claim(documentId, now, more);
    if (!result.claimed) throw new Error(`refused: ${result.reason}`);
    return result.id;
  }

  const waiting = async (ids: string[], from = FROM) =>
    (await listTimestampWaiting(prisma, from))
      .map((file) => file.documentId)
      .filter((id) => ids.includes(id));

  const certificate = () => {
    const sha256 = randomBytes(32).toString("hex");
    return { key: `documents/timestamp/${sha256}.pdf`, sha256, byteSize: 2_000 };
  };
  const verified = (stampedAt: Date): TimestampResult => ({
    verified: true,
    stampedAt,
    authority: "Example TSA",
    expiresAt: new Date(stampedAt.getTime() + 3_650 * DAYS),
  });
  const rejected: TimestampResult = { verified: false, problem: "確認できないテスト" };

  it("waits only for kept photos of paper that an expense uses", async () => {
    const target = await used();
    const invoice = await used({ kind: "invoice_in" });
    const unused = await photo();
    const pdf = await used({
      mime: "application/pdf",
      storageKey: `documents/2360/05/${newId()}.pdf`,
    });
    const png = await used({ mime: "image/png", storageKey: `documents/2360/05/${newId()}.png` });
    const mailed = await used({ source: "email" });
    const contract = await used({ kind: "contract" });
    const voided = await used();
    await voidDocument(prisma, { id: voided.id, reason: "テスト" }, { actor });
    const ids = [target, invoice, unused, pdf, png, mailed, contract, voided].map(({ id }) => id);

    expect(await waiting(ids)).toEqual([target.id, invoice.id]);
    expect(await waiting(ids, "2999-01-01")).toEqual([]);
    for (const id of [unused.id, pdf.id, voided.id]) {
      expect(await claim(id, moment(2100))).toEqual({ claimed: false, reason: "not_target" });
    }
  });

  it("never sends the same photo twice by itself", async () => {
    const { id } = await used();
    const now = moment(2110);
    const [first, second] = await Promise.all([claim(id, now), claim(id, now)]);
    expect([first.claimed, second.claimed].sort()).toEqual([false, true]);
    if (first.claimed) await recordTimestampSend(prisma, first.id, "sent", { actor });
    if (second.claimed) await recordTimestampSend(prisma, second.id, "sent", { actor });
    expect(await waiting([id])).toEqual([]);
    expect(await claim(id, now)).toEqual({ claimed: false, reason: "busy" });
    // Asking again is for a request that will not come back by itself.
    expect(await claim(id, now, { again: true })).toEqual({ claimed: false, reason: "busy" });
    expect((await claim(id, new Date(now.getTime() + 25 * HOUR), { again: true })).claimed).toBe(
      true,
    );
  });

  it("audits what became of each request, and only when it changes", async () => {
    const { id } = await used();
    const request = await claimed(id, moment(2115));
    await recordTimestampSend(prisma, request, "failed", { actor, problem: "送れませんでした" });
    await recordTimestampSend(prisma, request, "sent", { actor });
    const logs = await prisma.auditLog.findMany({
      where: { entityId: id, action: "document.timestamp_send" },
    });
    expect(logs.map(({ before, after }) => [before, after])).toEqual([
      [{ status: "sending" }, { status: "failed", problem: "送れませんでした" }],
    ]);
    expect(await prisma.documentTimestamp.findUnique({ where: { id: request } })).toMatchObject({
      status: "failed",
    });
  });

  it("retries a refused send three times, and an unknown one never", async () => {
    const { id } = await used();
    const now = moment(2120);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await waiting([id])).toEqual([id]);
      await recordTimestampSend(prisma, await claimed(id, now), "failed", {
        actor,
        problem: "送れませんでした",
      });
    }
    expect(await waiting([id])).toEqual([]);
    expect(await claim(id, now)).toEqual({ claimed: false, reason: "busy" });
    expect(await countTimestampRequests(prisma, now)).toBe(0);
    // A person can still ask.
    expect((await claim(id, now, { again: true })).claimed).toBe(true);

    const other = await used();
    await recordTimestampSend(prisma, await claimed(other.id, now), "unknown", { actor });
    expect(await waiting([other.id])).toEqual([]);
    expect(await claim(other.id, now)).toEqual({ claimed: false, reason: "busy" });
  });

  it("stops at the month's allowance, counted over 31 days", async () => {
    const documents = [await used(), await used(), await used()];
    const [a, b, c] = documents.map(({ id }) => id) as [string, string, string];
    const now = moment(2130);
    await recordTimestampSend(prisma, await claimed(a, now), "sent", { actor });
    await recordTimestampSend(prisma, await claimed(b, now), "failed", { actor });
    expect((await claim(c, now, { limit: 2 })).claimed).toBe(true);
    expect(await claim(b, now, { limit: 2 })).toEqual({ claimed: false, reason: "quota" });
    const later = new Date(now.getTime() + 32 * DAYS);
    expect(await countTimestampRequests(prisma, later)).toBe(0);
    expect((await claim(b, later, { limit: 2 })).claimed).toBe(true);
  });

  it("keeps the certificate with the request and never lets a bad one replace it", async () => {
    const { id } = await used();
    const now = moment(2140);
    expect(await getDocumentTimestamp(prisma, id, FROM, now)).toMatchObject({ state: "waiting" });
    expect(await getDocumentTimestamp(prisma, id, null, now)).toBeNull();
    await recordTimestampSend(prisma, await claimed(id, now), "sent", { actor });
    expect(await getDocumentTimestamp(prisma, id, FROM, now)).toMatchObject({ state: "sent" });

    const file = certificate();
    const options = { actor, now };
    expect(await recordTimestampCertificate(prisma, id, file, verified(now), options)).toBe(
      "recorded",
    );
    expect(await recordTimestampCertificate(prisma, id, file, verified(now), options)).toBe(
      "known",
    );
    expect(await recordTimestampCertificate(prisma, id, certificate(), rejected, options)).toBe(
      "ignored",
    );
    const view = await getDocumentTimestamp(prisma, id, FROM, now);
    expect(view).toMatchObject({
      state: "verified",
      authority: "Example TSA",
      problem: null,
      certificate: { key: file.key, sha256: file.sha256 },
    });
    expect(await prisma.documentTimestamp.count({ where: { documentId: id } })).toBe(1);
    const actions = await prisma.auditLog.findMany({
      where: { entityId: id, action: { startsWith: "document.timestamp" } },
      orderBy: { id: "asc" },
    });
    expect(actions.map(({ action }) => action)).toEqual([
      "document.timestamp_request",
      "document.timestamp_send",
      "document.timestamp_verify",
    ]);
    expect(JSON.stringify(await exportBackupSnapshot(prisma))).toContain(file.sha256);

    // Verifying again can also take the answer back.
    await recordTimestampCheck(prisma, view!.certificate!.id, rejected, options);
    expect(await getDocumentTimestamp(prisma, id, FROM, now)).toMatchObject({
      state: "rejected",
      problem: "確認できないテスト",
      stampedAt: null,
      authority: null,
    });
  });

  it("takes a certificate that nobody asked the system for", async () => {
    const { id } = await used();
    const now = moment(2150);
    await recordTimestampCertificate(prisma, id, certificate(), verified(now), { actor, now });
    expect(await getDocumentTimestamp(prisma, id, FROM, now)).toMatchObject({ state: "verified" });
    expect(await waiting([id])).toEqual([]);
    expect(await countTimestampRequests(prisma, now)).toBe(1);
  });

  it("puts what a person has to look at in 要対応", async () => {
    await prisma.documentTimestamp.deleteMany({});
    const overdue = await used({ originalName: "overdue.jpg" });
    const bad = await used();
    const fine = await used();
    const sentAt = new Date(Date.now() - 2 * DAYS);
    await recordTimestampSend(prisma, await claimed(overdue.id, sentAt), "sent", { actor });
    await recordTimestampCertificate(prisma, bad.id, certificate(), rejected, {
      actor,
      now: new Date(),
    });
    await recordTimestampCertificate(prisma, fine.id, certificate(), verified(new Date()), {
      actor,
      now: new Date(),
    });

    const settings = { from: FROM, monthlyLimit: 100 };
    const items = await listTimestampAttention(prisma, settings, new Date());
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ documentId: overdue.id, state: "overdue" }),
        expect.objectContaining({ documentId: bad.id, state: "rejected" }),
      ]),
    );
    expect(items).toHaveLength(2);

    const queued = await used();
    const full = await listTimestampAttention(prisma, { ...settings, monthlyLimit: 3 }, new Date());
    expect(full.at(-1)).toMatchObject({ kind: "quota" });
    expect(await waiting([queued.id])).toEqual([queued.id]);

    const today = "2360-05-20" as CalendarDate;
    const center = await loadActionCenter(prisma, today, {
      commentRole: "owner",
      timestamp: settings,
    });
    expect(center.items.find((item) => item.key === `timestamp:${overdue.id}`)).toMatchObject({
      title: "overdue.jpg",
      status: "タイムスタンプの証明書が届いていません",
      href: `/books/evidence/${overdue.id}`,
    });
    const off = await loadActionCenter(prisma, today, { commentRole: "owner" });
    expect(off.items.some((item) => item.key.startsWith("timestamp"))).toBe(false);
  });
});
