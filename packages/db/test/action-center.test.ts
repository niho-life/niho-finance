import { collectActions, type ActionItem } from "../src/action-center";
import type { MailDeliveryStatus } from "../src/features/delivery-actions";
import type { Feature } from "../src/features/types";
import { describe, expect, it, vi } from "vitest";
import { payrollUnconfirmedActions } from "../src/payroll-edit-draft";
import type { Db } from "../src/audit";
import {
  isDepositCandidate,
  missingRecordedFields,
  isLikelyWalletTransfer,
  matchActionEvidence,
} from "../src/features/books";
import { expenseEvidenceDetails } from "../src/document-expenses";
import { documentsShareRecordedTransaction, type ReadingProposal } from "../src/reading";

it("管理者にだけ36時間を過ぎた外の控えを知らせる", async () => {
  const db = { chatSettings: { findFirst: () => null } } as unknown as Db;
  const offsiteLastAt = "2027-01-01T00:00:00Z";
  const boundary = Date.parse(offsiteLastAt) + 36 * 3600000;
  const actions = (commentRole: "owner" | "accountant", last = offsiteLastAt) =>
    collectActions([], db, "2027-01-02", {
      commentRole,
      offsiteLastAt: last,
      offsiteUnconfirmedSince: offsiteLastAt,
    });
  const now = vi.spyOn(Date, "now").mockReturnValue(boundary);
  try {
    expect((await actions("owner")).total).toBe(0);
    now.mockReturnValue(boundary + 1);
    const result = await actions("owner");
    expect(result.total).toBe(1);
    expect(result.counts.record).toBe(1);
    expect(result.urgent).toEqual(result.items);
    expect(result.items[0]).toMatchObject({
      title: "控えをサーバーの外へ送れていません",
      href: "/settings/export",
    });
    expect((await actions("accountant")).total).toBe(0);
    const key = await actions("owner", "2027-01-02T00:00:00Z");
    expect(key.total).toBe(1);
    expect(key.items[0]?.title).toBe("控えの復元の鍵を確かめる");
  } finally {
    now.mockRestore();
  }
});

it("送信メールの停止と確認待ちの予約を、期日のある物より先に出す", async () => {
  const db = {
    documentMailSchedule: { findMany: () => [{ invoiceId: "invoice", receiptId: null }] },
    company: { findFirst: () => ({ invoicingEnabled: true }) },
    chatSettings: { findFirst: () => null },
  } as unknown as Db;
  const due = { key: "due", date: "2027-01-02", dueDate: "2027-01-02" } as unknown as ActionItem;
  const feature = {
    key: "due",
    // eslint-disable-next-line @typescript-eslint/require-await
    async *actions() {
      yield [due];
    },
  } as unknown as Feature;
  const keys = async (mailStatus: MailDeliveryStatus) =>
    (
      await collectActions([feature], db, "2027-01-02", { commentRole: "accountant", mailStatus })
    ).items.map((item) => item.key);
  expect(
    await keys({
      stopped: [{ id: "sender", purpose: "customer" }],
      customerReady: false,
      customerStopped: true,
    }),
  ).toEqual(["mail-stopped:sender", "due"]);
  expect(await keys({ stopped: [], customerReady: true, customerStopped: false })).toEqual([
    "mail-held:invoice",
    "due",
  ]);
});

const line = { id: "a", date: "2026-12-10", amount: -3_300n, partner: "架空 Ａ商店" } as const;
const receipt = {
  id: "receipt",
  date: "2026-12-13",
  amount: 3_300n,
  partner: " 架空  A商店 ",
  title: "領収書.pdf",
} as const;

describe("要対応の明細と証憑の組み合わせ", () => {
  it("pairs equal integer yen across the inclusive 3-day window and ranks reference candidates", () => {
    const { pairs, candidates } = matchActionEvidence(
      [line],
      [
        { ...receipt, id: "reference", date: "2026-12-06" },
        { ...receipt, id: "other-amount", amount: 3_301n },
        { ...receipt, id: "outside-window", date: "2026-12-18" },
        receipt,
      ],
    );
    expect(pairs.get("a")).toMatchObject({ id: "receipt", days: 3, samePartner: true });
    expect(candidates.get("a")?.map((item) => item.id)).toEqual(["receipt", "reference"]);
  });

  it("leaves overlapping rows separate, even when only one candidate has the same partner", () => {
    expect(
      matchActionEvidence(
        [line],
        [{ ...receipt, id: "different", date: "2026-12-10", partner: "別の店" }, receipt],
      )
        .candidates.get("a")
        ?.map((item) => item.id),
    ).toEqual(["receipt", "different"]);
    expect(
      matchActionEvidence(
        [line],
        [{ ...receipt, id: "different", date: "2026-12-10", partner: "別の店" }, receipt],
      ).pairs.size,
    ).toBe(0);
    expect(
      matchActionEvidence([line, { ...line, id: "b", date: "2026-12-14" }], [receipt]).pairs.size,
    ).toBe(0);
  });

  it("offers foreign documents by date without auto-confirming or reusing the foreign amount as yen", () => {
    const foreign = {
      ...receipt,
      amount: null,
      foreignAmount: { currency: "USD", amount: "12.340" },
    };
    const result = matchActionEvidence([{ ...line, walletKind: "card" }], [foreign]);
    expect(result.pairs.size).toBe(0);
    expect(result.candidates.get("a")).toEqual([
      expect.objectContaining({
        id: "receipt",
        amount: null,
        foreignAmount: { currency: "USD", amount: "12.340" },
      }),
    ]);
    expect(matchActionEvidence([{ ...line, walletKind: "bank" }], [foreign]).candidates.size).toBe(
      0,
    );
  });

  it("excludes duplicates only for an explicitly shared transaction link", () => {
    const entry = (id: string) => ({
      journalEntryId: id,
      walletTransactionId: null,
      invoiceId: null,
    });
    expect(documentsShareRecordedTransaction([entry("same")], [entry("same")])).toBe(true);
    expect(documentsShareRecordedTransaction([entry("first")], [entry("second")])).toBe(false);
    expect(documentsShareRecordedTransaction([], [])).toBe(false);
  });

  it("uses safe unsaved proposals without replacing values already confirmed by the owner", () => {
    const proposal = {
      status: "proposed",
      rows: [
        { field: "txnDate", proposed: "2026-12-01", defaultChecked: true },
        { field: "amount", proposed: "1234", defaultChecked: true },
        {
          field: "partner",
          proposed: "読取先",
          proposedLabel: "読取先",
          partnerMatch: null,
          defaultChecked: true,
        },
      ],
      rates: [{ estimatedTaxCategory: "purchase_10_ni" }],
    } as unknown as ReadingProposal;
    const empty = {
      txnDate: null,
      amount: null,
      partnerId: null,
      partnerName: null,
      displayPartnerName: null,
      invoiceRegistrationNumber: null,
      note: null,
    } as const;
    expect(expenseEvidenceDetails(empty, proposal)).toMatchObject({
      date: "2026-12-01",
      amount: 1_234n,
      partner: { kind: "candidate", name: "読取先" },
      taxCategoryCode: "purchase_10_ni",
      registrationNumberPresent: false,
    });
    expect(
      expenseEvidenceDetails(
        {
          ...empty,
          txnDate: "2026-12-02",
          amount: 2_000n,
          partnerName: "確定先",
          displayPartnerName: "確定先",
        },
        proposal,
      ),
    ).toMatchObject({
      date: "2026-12-02",
      amount: 2_000n,
      partner: { kind: "candidate", name: "確定先" },
    });
  });
});

it("在職中の未確定月のうち支払日まで7日以内の給与を要対応に出す", async () => {
  const db = {
    payrollRun: {
      findMany: () =>
        Promise.resolve([{ payMonth: "2026-10", paymentDate: new Date("2026-10-25") }]),
    },
    employee: {
      findMany: () => Promise.resolve([{ hiredOn: new Date("2026-10-01"), leftOn: null }]),
    },
    payrollEditDraft: { findMany: () => Promise.resolve([]) },
    fiscalYear: { findFirst: () => Promise.resolve({ startDate: new Date("2026-01-01") }) },
  } as unknown as Db;
  expect(await payrollUnconfirmedActions(db, "2026-12-17")).toMatchObject([
    { key: "unconfirmed-payroll:2026-11", status: "未確定" },
  ]);
  expect(await payrollUnconfirmedActions(db, "2026-12-18")).toMatchObject([
    { key: "unconfirmed-payroll:2026-12", dueDate: "2026-12-25" },
    { key: "unconfirmed-payroll:2026-11", dueDate: "2026-11-25" },
  ]);
});

describe("明細の振替候補", () => {
  const destinations = [
    { kind: "cash", name: "手許現金" },
    { kind: "card", name: "架空カード" },
  ];

  it("ATM 引出とカード代金の出金を振替候補にする", () => {
    expect(isLikelyWalletTransfer("ATM引出", "bank", -10_000n, destinations)).toBe(true);
    expect(isLikelyWalletTransfer("架空カード引落", "bank", -10_000n, destinations)).toBe(true);
  });

  it("経費・手数料・相手口座のない明細を振替候補にしない", () => {
    expect(isLikelyWalletTransfer("架空文具店", "bank", -1_100n, destinations)).toBe(false);
    expect(isLikelyWalletTransfer("ATM振込 架空文具店", "bank", -1_100n, destinations)).toBe(false);
    expect(isLikelyWalletTransfer("ATM", "bank", -10_000n, destinations)).toBe(false);
    expect(isLikelyWalletTransfer("ATM手数料", "bank", -110n, destinations)).toBe(false);
    expect(isLikelyWalletTransfer("ATM引出", "bank", -10_000n, [])).toBe(false);
    expect(isLikelyWalletTransfer("カード引落", "bank", -10_000n, [destinations[0]!])).toBe(false);
    expect(isLikelyWalletTransfer("ATM引出", "card", -10_000n, destinations)).toBe(false);
  });
});

it("keeps the original insertion order for ties and counts only actionable rows", async () => {
  const today = "2026-12-10";
  const row = (title: string, fields: Partial<ActionItem> = {}): ActionItem => ({
    key: "same",
    category: "record",
    kind: "problem",
    date: today,
    title,
    status: "未完了",
    label: "確認",
    ...fields,
  });
  const waiting = row("明細待ち", { kind: "waiting" });
  const feature = (actions: Feature["actions"]): Feature => ({
    actions,
    openWork: () => Promise.resolve({}),
  });
  const result = await collectActions(
    [
      feature(async function* () {
        yield;
        yield Promise.resolve([row("帳簿"), row("明細1", { key: "statement:1", date: null })]);
        yield [row("発行")];
        yield [
          row("明細2", { key: "statement:2", date: null }),
          row("支払", { category: "payment", dueDate: today }),
        ];
        return [waiting];
      }),
      feature(async function* () {
        yield Promise.resolve([row("給与")]);
        yield [row("変更届")];
      }),
      feature(async function* () {
        yield;
        yield;
        yield Promise.resolve([row("勤怠")]);
      }),
    ],
    {} as Db,
    today,
    {},
  );
  expect(result.items.map((item) => item.title)).toEqual([
    "支払",
    "給与",
    "帳簿",
    "変更届",
    "発行",
    "勤怠",
    "明細2",
    "明細1",
  ]);
  expect(result.total).toBe(8);
  expect(result.counts).toEqual({ record: 7, payment: 1, sales: 0, deadline: 0 });
  expect(result.urgent).toEqual(result.items.slice(0, 3));
  expect(result.waiting).toEqual([waiting]);
});

it("未入金の合計以内と一部照合済みの入金を候補にする", () => {
  const targets = [{ balance: 2000n }, { balance: 3000n }];
  expect(isDepositCandidate({ remaining: 5001n, amount: 5001n }, targets)).toBe(false);
  expect(isDepositCandidate({ remaining: 5000n, amount: 5000n }, targets)).toBe(true);
  expect(isDepositCandidate({ remaining: 6000n, amount: 7000n }, [])).toBe(true);
});

it("記録済みの証憑の未入力項目を保存済みの値で判定する", () => {
  const document = { partnerId: null, partnerName: null, txnDate: null, amount: null };
  expect(missingRecordedFields(document)).toBe("取引先・日付・金額");
  expect(missingRecordedFields({ ...document, amount: 0n })).toBe("取引先・日付");
  expect(missingRecordedFields({ ...document, partnerId: "a", txnDate: new Date() })).toBe("金額");
});
