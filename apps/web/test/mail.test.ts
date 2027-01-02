import { classifyMailFailure, mailFailureText } from "../lib/mail/failure";

import { mailSource, invoiceSenderReady } from "../lib/mail/source";
import { personalDataCipher, readMailSenderForm } from "@niho-finance/db";
import type * as Db from "@niho-finance/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkMail, sendMail, type MailEnv } from "../lib/mail";

const rows = vi.hoisted(() =>
  vi.fn(() => [] as Awaited<ReturnType<typeof Db.mailSenderRows>>[number][]),
);
const owners = vi.hoisted(() => vi.fn(() => [] as { email: string }[]));
const lookup = vi.hoisted(() => vi.fn<() => Promise<{ address: string; family: number }[]>>());
vi.mock("node:dns/promises", () => ({ lookup }));
const brand = vi.hoisted(() => vi.fn().mockResolvedValue({ name: "NIHO Office" }));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({ user: { findMany: owners } }),
  mailSenderRows: rows,
  getBranding: brand,
}));
const createTransport = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ createTransport }));

const BASE: MailEnv = {
  NIHO_FINANCE_MAIL: "log",
  NIHO_FINANCE_MAIL_FROM: "books@example.com",
  NIHO_FINANCE_MAIL_TO: ["owner@example.com"],
  NIHO_FINANCE_SMTP_HOST: "smtp.example.com",
  NIHO_FINANCE_SMTP_PORT: 465,
  NIHO_FINANCE_SMTP_USER: "books@example.com",
  NIHO_FINANCE_SMTP_PASSWORD: "app-password",
};

function loggedLines(spy: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
}

afterEach(() => {
  vi.restoreAllMocks();
  createTransport.mockReset();
  rows.mockReset();
  owners.mockReset();
  vi.unstubAllEnvs();
});

describe("sendMail", () => {
  it("logs counts without recipients, subjects, text or filenames", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const result = await sendMail(
      {
        subject: "期限のお知らせ（2026-11-20）",
        text: "本日\n- 2026-11-20 テスト\n",
        attachments: [{ filename: "a.txt", content: "abc" }],
      },
      BASE,
    );
    expect(result).toEqual({ ok: true, transport: "log", messageId: null });
    const [line] = loggedLines(log);
    expect(line).toMatchObject({
      severity: "INFO",
      event: "mail.logged",
      recipients: 1,
      attachments: 1,
    });
    expect(JSON.stringify(line)).not.toMatch(/owner@example|期限のお知らせ|テスト|a.txt/);
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("表示名を件名に使う", async () => {
    brand.mockResolvedValueOnce({ name: "架空の勤怠" });
    const send = vi.fn().mockResolvedValue({ messageId: "<id@example.test>" });
    createTransport.mockReturnValue({ sendMail: send, close: vi.fn() });
    await sendMail({ subject: "通知", text: "本文" }, { ...BASE, NIHO_FINANCE_MAIL: "smtp" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "[架空の勤怠] 通知",
        replyTo: undefined,
        headers: undefined,
      }),
    );
  });

  it("sends the subject as it is with prefixSubject: false (mail to customers)", async () => {
    const send = vi.fn().mockResolvedValue({ messageId: "<id@example.test>" });
    createTransport.mockReturnValue({ sendMail: send, close: vi.fn() });
    await sendMail(
      {
        to: ["billing@example.com"],
        subject: "請求書（INV-2026-0001）のご送付",
        text: "t",
        prefixSubject: false,
        replyTo: "replies@example.test",
        headers: { "X-Delivery-Id": "123" },
      },
      { ...BASE, NIHO_FINANCE_MAIL: "smtp" },
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "請求書（INV-2026-0001）のご送付",
        replyTo: "replies@example.test",
        headers: { "X-Delivery-Id": "123" },
      }),
    );
  });

  it("uses the message's recipients over NIHO_FINANCE_MAIL_TO", async () => {
    const send = vi.fn().mockResolvedValue({ messageId: "<id@example.test>" });
    createTransport.mockReturnValue({ sendMail: send, close: vi.fn() });
    await sendMail(
      { to: ["accountant@example.com"], subject: "s", text: "t" },
      { ...BASE, NIHO_FINANCE_MAIL: "smtp" },
    );
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: ["accountant@example.com"] }));
  });

  it("fails without recipients", async () => {
    const result = await sendMail(
      { subject: "s", text: "t" },
      { ...BASE, NIHO_FINANCE_MAIL_TO: [] },
    );
    expect(result).toEqual({
      ok: false,
      error: "メールの宛先がありません（NIHO_FINANCE_MAIL_TO）",
    });
  });

  it("does not try SMTP when its settings are missing, and names them without values", async () => {
    const result = await sendMail(
      { subject: "s", text: "t" },
      {
        ...BASE,
        NIHO_FINANCE_MAIL: "smtp",
        NIHO_FINANCE_MAIL_FROM: undefined,
        NIHO_FINANCE_SMTP_PASSWORD: undefined,
      },
    );
    expect(result).toEqual({
      ok: false,
      error: "SMTP の設定が足りません（NIHO_FINANCE_MAIL_FROM、NIHO_FINANCE_SMTP_PASSWORD）",
    });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("returns the SMTP error instead of throwing", async () => {
    createTransport.mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(new Error("535 authentication failed")),
      close: vi.fn(),
    });
    const result = await sendMail(
      { subject: "s", text: "t" },
      { ...BASE, NIHO_FINANCE_MAIL: "smtp" },
    );
    expect(result).toEqual({ ok: false, error: "535 authentication failed" });
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.example.com", port: 465, secure: true }),
    );
  });

  it.each([
    [{ code: "EAUTH", command: "AUTH PLAIN" }, "smtp_rejected"],
    [{ code: "EMESSAGE", command: "DATA", responseCode: 554 }, "smtp_rejected"],
    [{ code: "ETIMEDOUT", command: "DATA" }, "smtp_unknown"],
    [{ code: "ECONNECTION", command: "DATA" }, "smtp_unknown"],
  ])("classifies only definite SMTP refusals when delivery is tracked", async (details, reason) => {
    createTransport.mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(Object.assign(new Error("SMTP diagnostic"), details)),
      close: vi.fn(),
    });
    await expect(
      sendMail(
        { subject: "s", text: "t", trackDelivery: true },
        {
          ...BASE,
          NIHO_FINANCE_MAIL: "smtp",
        },
      ),
    ).resolves.toEqual({
      ok: false,
      error: "メールの送付結果を確認してください",
      deliveryFailure: reason,
    });
  });

  it("treats partial delivery as uncertain so accepted recipients are not mailed twice", async () => {
    createTransport.mockReturnValue({
      sendMail: vi.fn().mockResolvedValue({
        accepted: ["accepted@example.com"],
        rejected: ["refused@example.com"],
      }),
      close: vi.fn(),
    });
    const result = await sendMail(
      {
        to: ["accepted@example.com", "refused@example.com"],
        subject: "s",
        text: "t",
        trackDelivery: true,
      },
      { ...BASE, NIHO_FINANCE_MAIL: "smtp" },
    );
    expect(result).toMatchObject({ ok: false, deliveryFailure: "smtp_unknown" });
  });
});

describe("checkMail", () => {
  it("passes with the log transport without connecting", async () => {
    expect(await checkMail(BASE)).toEqual({ ok: true, transport: "log" });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it("fails without recipients", async () => {
    expect(await checkMail({ ...BASE, NIHO_FINANCE_MAIL_TO: [] })).toEqual({
      ok: false,
      error: "メールの宛先がありません（NIHO_FINANCE_MAIL_TO）",
    });
  });

  it("logs in to the SMTP server without sending", async () => {
    const transport = {
      verify: vi.fn().mockResolvedValue(true),
      sendMail: vi.fn(),
      close: vi.fn(),
    };
    createTransport.mockReturnValue(transport);
    expect(await checkMail({ ...BASE, NIHO_FINANCE_MAIL: "smtp" })).toEqual({
      ok: true,
      transport: "smtp",
    });
    expect(transport.verify).toHaveBeenCalledOnce();
    expect(transport.sendMail).not.toHaveBeenCalled();
    expect(transport.close).toHaveBeenCalledOnce();
  });

  it("returns a refused login instead of throwing", async () => {
    createTransport.mockReturnValue({
      verify: vi.fn().mockRejectedValue(new Error("535 authentication failed")),
      close: vi.fn(),
    });
    expect(await checkMail({ ...BASE, NIHO_FINANCE_MAIL: "smtp" })).toEqual({
      ok: false,
      error: "535 authentication failed",
    });
  });

  it("names missing SMTP settings without connecting", async () => {
    expect(
      await checkMail({ ...BASE, NIHO_FINANCE_MAIL: "smtp", NIHO_FINANCE_SMTP_USER: undefined }),
    ).toEqual({ ok: false, error: "SMTP の設定が足りません（NIHO_FINANCE_SMTP_USER）" });
    expect(createTransport).not.toHaveBeenCalled();
  });
});

describe("画面の送信メール", () => {
  const env = { ...BASE, NIHO_FINANCE_MAIL: undefined };
  const key = (n: number) =>
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "test", keys: { test: Buffer.alloc(32, n).toString("base64url") } }),
    );
  function sender(purpose: string, status = "active") {
    return {
      purpose,
      status,
      id: purpose,
      companyId: "fixture",
      kind: "smtp",
      host: "smtp.example.com",
      port: 587,
      username: "user",
      fromName: "架空商事",
      fromAddress: "sender@example.com",
      passwordCipher: personalDataCipher().encrypt("fixture-secret", {
        field: "mail_sender",
        id: purpose,
      }),
      stoppedAt: null,
      stopReason: null,
      authFailures: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      testTo: null,
      testedAt: null,
      testResult: null,
    };
  }
  it("明示した log、画面、配備、既定の順に使う", async () => {
    key(1);
    const customer = sender("customer");
    const internal = sender("internal");
    rows.mockReturnValue([customer]);
    vi.stubEnv("NIHO_FINANCE_MAIL", "");
    expect(await invoiceSenderReady()).toBe(true);
    expect((await mailSource("customer", { env: BASE })).mode).toBe("log");
    expect(await mailSource("internal", { env })).toMatchObject({ row: { id: "customer" } });
    const deployed = { ...env, NIHO_FINANCE_MAIL: "smtp" as const };
    expect(await mailSource("customer", { env: deployed })).toMatchObject({
      row: { id: "customer" },
    });
    rows.mockReturnValue([customer, { ...internal, stoppedAt: new Date(), stopReason: "auth" }]);
    expect(await mailSource("internal", { env: deployed })).toMatchObject({
      mode: "stopped",
      reason: "auth",
    });
    expect((await mailSource("customer", { env: deployed })).mode).toBe("smtp");
    key(2);
    expect(
      await sendMail({ subject: "通知", text: "本文", purpose: "customer" }, deployed),
    ).toMatchObject({ category: "stopped" });
    expect(createTransport).not.toHaveBeenCalled();
    rows.mockReturnValue([sender("customer", "candidate")]);
    expect(await mailSource("customer", { env: deployed })).toMatchObject({
      mode: "smtp",
      from: BASE.NIHO_FINANCE_MAIL_FROM,
    });
    expect(await mailSource("customer", { env })).toEqual({ mode: "log" });
  });
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "fd00:ec2::254",
    "::ffff:10.0.0.1",
  ])("混在する内部アドレス %s を断る", async (address) => {
    key(1);
    rows.mockReturnValue([sender("customer")]);
    lookup.mockResolvedValueOnce([
      { address: "8.8.8.8", family: 4 },
      { address, family: address.includes(":") ? 6 : 4 },
    ]);
    expect(await sendMail({ subject: "通知", text: "本文" }, env)).toMatchObject({
      category: "blocked",
    });
    expect(createTransport).not.toHaveBeenCalled();
  });
  it("全管理者へ送り、確認した IPv4 と元の名前を固定する", async () => {
    key(1);
    rows.mockReturnValue([sender("customer")]);
    const emails = ["one@example.com", "two@example.com"];
    owners.mockReturnValue(emails.map((email) => ({ email })));
    lookup.mockClear().mockResolvedValueOnce([
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "8.8.8.8", family: 4 },
    ]);
    const send = vi.fn().mockResolvedValue({ messageId: "id" });
    createTransport.mockReturnValue({ sendMail: send, close: vi.fn() });
    expect(
      await sendMail({ subject: "通知", text: "本文" }, { ...env, NIHO_FINANCE_MAIL_TO: [] }),
    ).toMatchObject({ ok: true });
    expect(owners).toHaveBeenCalledWith({
      where: { role: "owner", isActive: true },
      select: { email: true },
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: emails,
        from: { name: "架空商事", address: "sender@example.com" },
      }),
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "8.8.8.8",
        servername: "smtp.example.com",
        secure: false,
        requireTLS: true,
        tls: { servername: "smtp.example.com", minVersion: "TLSv1.2", rejectUnauthorized: true },
      }),
    );
  });
  it("別の設定だけ二度目の接続確認を行う", async () => {
    key(1);
    rows.mockReturnValue([sender("customer"), sender("internal")]);
    lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const verify = vi.fn();
    createTransport.mockReturnValue({ verify, close: vi.fn() });
    await checkMail(env);
    expect(verify).toHaveBeenCalledTimes(2);
    rows.mockReturnValue([sender("customer")]);
    await checkMail(env);
    expect(verify).toHaveBeenCalledTimes(3);
  });
});

it.each([
  [{ code: "EAUTH", responseCode: 535 }, "auth"],
  [{ code: "EAUTH", responseCode: 535, response: "535 4.7.0" }, "limit"],
  [{ code: "EAUTH", responseCode: 454 }, "limit"],
  [{ code: "EAUTH", responseCode: 421 }, "limit"],
  [{ command: "DATA", responseCode: 550, response: "550 5.4.5" }, "limit"],
  [{ code: "EENVELOPE", command: "MAIL FROM", responseCode: 550 }, "sender"],
  [{ code: "ETLS", command: "STARTTLS", responseCode: 502 }, "tls"],
  [{ code: "ESOCKET", originalCode: "ERR_TLS_CERT_ALTNAME_INVALID" }, "certificate"],
  [{ code: "ESOCKET", originalCode: "CERT_HAS_EXPIRED" }, "certificate"],
  [{ code: "ETIMEDOUT" }, "connection"],
] as const)("SMTP の拒否を分類する %o", (failure, expected) => {
  const category = classifyMailFailure(failure);
  expect(category).toBe(expected);
  expect(mailFailureText(category, "google")).toBeTruthy();
});

it.each([
  "127.0.0.1",
  "::1",
  "0x7f.1",
  "2130706433",
  "localhost",
  "smtp.local",
  "smtp.internal",
  "smtp.example.com.",
  "foo..com",
  "a".repeat(254) + ".com",
])("保存時に %s を断る", (host) => {
  const form = new FormData();
  form.set("kind", "smtp");
  form.set("host", host);
  expect(() => readMailSenderForm(form)).toThrow("このサーバーの名前は使えません");
});
it.each(["smtp.office365.com", "smtp.outlook.com"])("Microsoft 365 の %s を断る", (host) => {
  const form = new FormData();
  form.set("kind", "smtp");
  form.set("host", host);
  expect(() => readMailSenderForm(form)).toThrow("Microsoft 365 のメールは、まだ設定できません");
});
it("Google の接続先を固定する", () => {
  const form = new FormData();
  form.set("purpose", "customer");
  form.set("kind", "google");
  form.set("host", "127.0.0.1");
  form.set("port", "25");
  form.set("username", "account@example.com");
  form.set("password", "abcd efgh ijkl mnop");
  const { data, password } = readMailSenderForm(form);
  expect(data).toMatchObject({
    host: "smtp.gmail.com",
    port: 465,
    fromAddress: "account@example.com",
  });
  expect(password === "abcdefghijklmnop").toBe(true);
  for (const [name, value] of [
    ["fromName", "name\n"],
    ["fromName", "a".repeat(61)],
    ["fromAddress", "a@example.com,b@example.com"],
  ]) {
    form.set(name!, value!);
    expect(() => readMailSenderForm(form)).toThrow();
    form.delete(name!);
  }
});
