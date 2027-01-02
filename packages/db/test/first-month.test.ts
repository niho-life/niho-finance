import type { CalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  buildFirstMonthGuide,
  FIRST_MONTH_STEP_KEYS,
  readSetupGuideState,
  type FirstMonthFacts,
  type FirstMonthStepKey,
  type SetupGuideState,
} from "../src/first-month";

const today: CalendarDate = "2026-11-20";

/** A book just out of the setup wizard: nothing of the guide is done yet. */
const NEW_BOOK: FirstMonthFacts = {
  startsAtFounding: true,
  handoverLeft: 0,
  hasBankOrCardWallet: false,
  hasDefaultWallets: false,
  hasEvidence: false,
  hasFirstExpense: false,
  hasImportBatch: false,
  stripe: { hasWallet: false, connected: false },
  activeRecurringCount: 0,
  policyEffectiveOn: null,
  activePartnerCount: 0,
  features: { invoicing: true, payroll: true },
  canHandlePayroll: true,
  hasInvoiceAccount: false,
  hasPayrollSettings: false,
  hasPayrollEmployee: false,
  foundingDeadlines: [],
};

const EMPTY: SetupGuideState = { checked: {}, shownAt: null };

const ALL_DONE: FirstMonthFacts = {
  startsAtFounding: true,
  handoverLeft: 0,
  hasBankOrCardWallet: true,
  hasDefaultWallets: true,
  hasEvidence: true,
  hasFirstExpense: true,
  hasImportBatch: true,
  stripe: { hasWallet: true, connected: true },
  activeRecurringCount: 2,
  policyEffectiveOn: "2026-11-10",
  activePartnerCount: 3,
  features: { invoicing: true, payroll: true },
  canHandlePayroll: true,
  hasInvoiceAccount: true,
  hasPayrollSettings: true,
  hasPayrollEmployee: true,
  foundingDeadlines: [
    { id: "d1", title: "法人設立届出書（税務署）", dueDate: "2027-01-02", completed: true },
  ],
};

function step(guide: ReturnType<typeof buildFirstMonthGuide>, key: FirstMonthStepKey) {
  const found = guide.steps.find((item) => item.key === key);
  if (!found) throw new Error(`no step ${key}`);
  return found;
}

function checked(...keys: FirstMonthStepKey[]): SetupGuideState {
  return {
    checked: Object.fromEntries(
      keys.map((key) => [key, { at: "2026-11-15T01:00:00.000Z", by: "owner@example.com" }]),
    ),
    shownAt: null,
  };
}

function deadline(id: string, dueDate: CalendarDate, completed = false) {
  return { id, title: `届出 ${id}`, dueDate, completed };
}

describe("buildFirstMonthGuide (10 §3.1)", () => {
  it("leaves 給与の設定 out for a person who may not open 給与", () => {
    const guide = buildFirstMonthGuide({ ...NEW_BOOK, canHandlePayroll: false }, EMPTY, today);
    expect(guide.steps.map((item) => item.key)).toEqual(
      FIRST_MONTH_STEP_KEYS.filter((key) => key !== "handover" && key !== "payroll-settings"),
    );
  });

  it("leaves the founding filings out for a company moving from other software", () => {
    const guide = buildFirstMonthGuide({ ...NEW_BOOK, startsAtFounding: false }, EMPTY, today);
    expect(guide.steps.map((item) => item.key)).toEqual(
      FIRST_MONTH_STEP_KEYS.filter((key) => key !== "filings"),
    );
    expect(guide.total).toBe(FIRST_MONTH_STEP_KEYS.length - 1);
    expect(guide.visible).toBe(true);
    expect(guide.steps[0]).toMatchObject({ key: "handover", href: "/settings/handover" });
  });

  it("has a step only for the features in use, and points 役員報酬 to one place (10 §4.9)", () => {
    const keys = (features: FirstMonthFacts["features"]) =>
      buildFirstMonthGuide({ ...NEW_BOOK, features }, EMPTY, today).steps.map((item) => item.key);
    expect(keys({ invoicing: true, payroll: false })).toContain("invoice-account");
    expect(keys({ invoicing: true, payroll: false })).not.toContain("payroll-settings");
    expect(keys({ invoicing: false, payroll: true })).not.toContain("invoice-account");
    expect(keys({ invoicing: false, payroll: true })).toContain("payroll-settings");
    const recurring = (payroll: boolean) =>
      step(
        buildFirstMonthGuide({ ...NEW_BOOK, features: { invoicing: true, payroll } }, EMPTY, today),
        "recurring",
      ).title;
    expect(recurring(true)).not.toContain("役員報酬");
    expect(recurring(false)).toContain("役員報酬");
  });

  it("lists the steps of a new book, none done, and shows the card", () => {
    const guide = buildFirstMonthGuide(NEW_BOOK, EMPTY, today);
    expect(guide.steps.map((item) => item.key)).toEqual(
      FIRST_MONTH_STEP_KEYS.filter((key) => key !== "handover"),
    );
    expect(guide.steps.map((item) => item.title)).toEqual([
      "口座をつなぐ",
      "現金・役員立替を確かめる",
      "手元の領収書を預ける",
      "最初の経費を記録する",
      "税務の届出",
      "明細の取込",
      "Stripe の接続",
      "定期取引の登録（家賃など）",
      "証憑の規程",
      "取引先の登録",
      "請求書の振込先",
      "給与の設定",
    ]);
    expect(guide.total).toBe(12);
    expect(guide.doneCount).toBe(0);
    expect(guide.allDone).toBe(false);
    expect(guide.shownAgain).toBe(false);
    expect(guide.visible).toBe(true);
    for (const item of guide.steps) {
      expect(item.done).toBe(false);
      expect(item.doneBy).toBeNull();
      expect(item.checkedAt).toBeNull();
      // Owner-facing text: no internal identifiers.
      expect(item.description).not.toMatch(/[a-z]+[._][a-z]+/);
    }
    expect(guide.steps.map((item) => [item.href, item.cta])).toEqual([
      ["/settings/wallets", "口座を登録する"],
      ["/settings/wallets", "口座を確かめる"],
      ["/documents", "領収書を預ける"],
      ["/entries/new", "経費を記録する"],
      ["/calendar", "期限を見る"],
      ["/imports", "取り込む"],
      ["/settings/wallets", "口座を作る"],
      ["/settings/recurring", "登録する"],
      ["/settings/documents-policy", "定める"],
      ["/settings/partners", "登録する"],
      ["/invoices/settings", "登録する"],
      ["/payroll/settings", "決める"],
    ]);
  });

  it("marks the account, default wallets, evidence, and first expense from the book", () => {
    const guide = buildFirstMonthGuide(
      {
        ...NEW_BOOK,
        hasBankOrCardWallet: true,
        hasDefaultWallets: true,
        hasEvidence: true,
        hasFirstExpense: true,
      },
      EMPTY,
      today,
    );
    for (const key of ["account", "default-wallets", "evidence", "first-expense"] as const) {
      expect(step(guide, key)).toMatchObject({ done: true, doneBy: "auto" });
    }
    expect(guide.doneCount).toBe(4);
  });

  it("keeps the payroll step until a person is ready", () => {
    const guide = buildFirstMonthGuide({ ...NEW_BOOK, hasPayrollSettings: true }, EMPTY, today);
    expect(step(guide, "payroll-settings")).toMatchObject({
      title: "役員・従業員の登録",
      description: "給与と役員報酬を払う人を登録します",
      href: "/payroll/employees",
      cta: "登録する",
      done: false,
    });
  });

  it("marks the import, the policy and the recurring items done from the book", () => {
    const guide = buildFirstMonthGuide(
      {
        ...NEW_BOOK,
        hasImportBatch: true,
        policyEffectiveOn: "2026-11-10",
        activeRecurringCount: 1,
      },
      EMPTY,
      today,
    );
    expect(guide.doneCount).toBe(3);
    for (const key of ["import", "records-policy", "recurring"] as const) {
      expect(step(guide, key)).toMatchObject({ done: true, doneBy: "auto" });
    }
    for (const key of [
      "account",
      "default-wallets",
      "evidence",
      "first-expense",
      "filings",
      "stripe",
      "partners",
    ] as const) {
      expect(step(guide, key)).toMatchObject({ done: false, doneBy: null });
    }
    expect(guide.visible).toBe(true);
  });

  it("marks partners and the Stripe connection done from the book", () => {
    const guide = buildFirstMonthGuide(
      { ...NEW_BOOK, activePartnerCount: 1, stripe: { hasWallet: true, connected: true } },
      EMPTY,
      today,
    );
    expect(step(guide, "partners").doneBy).toBe("auto");
    expect(step(guide, "stripe").doneBy).toBe("auto");
  });

  it("counts a step checked by hand as manual, and the book's own as auto when both apply", () => {
    const guide = buildFirstMonthGuide(
      { ...NEW_BOOK, activePartnerCount: 2 },
      checked("stripe", "partners"),
      today,
    );
    expect(step(guide, "stripe")).toMatchObject({
      done: true,
      doneBy: "manual",
      checkedAt: "2026-11-15T01:00:00.000Z",
    });
    expect(step(guide, "partners")).toMatchObject({
      done: true,
      doneBy: "auto",
      checkedAt: "2026-11-15T01:00:00.000Z",
    });
    expect(guide.doneCount).toBe(2);
  });

  it("hides the card once every step is done, and shows it again after ホームに表示する", () => {
    const done = buildFirstMonthGuide(ALL_DONE, EMPTY, today);
    expect(done).toMatchObject({ doneCount: 12, allDone: true, shownAgain: false, visible: false });

    const byHand = buildFirstMonthGuide(
      NEW_BOOK,
      checked(
        "account",
        "default-wallets",
        "evidence",
        "first-expense",
        "filings",
        "import",
        "stripe",
        "recurring",
        "records-policy",
        "partners",
        "invoice-account",
        "payroll-settings",
      ),
      today,
    );
    expect(byHand).toMatchObject({ doneCount: 12, allDone: true, visible: false });

    const shown = buildFirstMonthGuide(
      ALL_DONE,
      { checked: {}, shownAt: "2026-11-21T00:00:00.000Z" },
      today,
    );
    expect(shown).toMatchObject({ allDone: true, shownAgain: true, visible: true });

    // Shown again while something is left: the card shows for that reason anyway.
    const left = buildFirstMonthGuide(
      NEW_BOOK,
      { checked: {}, shownAt: "2026-11-21T00:00:00.000Z" },
      today,
    );
    expect(left).toMatchObject({ allDone: false, shownAgain: true, visible: true });
  });

  it("says the Stripe step's entry once a Stripe wallet exists", () => {
    const guide = buildFirstMonthGuide(
      { ...NEW_BOOK, stripe: { hasWallet: true, connected: false } },
      EMPTY,
      today,
    );
    expect(step(guide, "stripe")).toMatchObject({
      href: "/imports",
      cta: "接続する",
      done: false,
    });
    const none = step(buildFirstMonthGuide(NEW_BOOK, EMPTY, today), "stripe");
    expect(none).toMatchObject({ href: "/settings/wallets", cta: "口座を作る" });
    expect(none.description).toContain("設定 › 口座");
  });

  describe("filings", () => {
    it("is not done before the morning sync made the deadlines", () => {
      const filings = step(buildFirstMonthGuide(NEW_BOOK, EMPTY, today), "filings");
      expect(filings).toMatchObject({
        done: false,
        noDeadlinesYet: true,
        deadlines: [],
        moreDeadlines: 0,
      });
    });

    it("lists the three nearest open deadlines and counts the rest", () => {
      const facts: FirstMonthFacts = {
        ...NEW_BOOK,
        foundingDeadlines: [
          deadline("e", "2027-03-31"),
          deadline("a", "2026-12-01"),
          deadline("done", "2026-11-01", true),
          deadline("c", "2027-01-02"),
          deadline("b", "2026-12-20"),
          deadline("d", "2027-02-28"),
        ],
      };
      const filings = step(buildFirstMonthGuide(facts, EMPTY, today), "filings");
      expect(filings.done).toBe(false);
      expect(filings.noDeadlinesYet).toBe(false);
      expect(filings.deadlines.map((item) => item.id)).toEqual(["a", "b", "c"]);
      expect(filings.deadlines[0]).toMatchObject({
        title: "届出 a",
        dueDate: "2026-12-01",
        statusText: "未完了",
        status: "open",
      });
      expect(filings.moreDeadlines).toBe(2);
    });

    it("says the state of each deadline on today (24 §1)", () => {
      const facts: FirstMonthFacts = {
        ...NEW_BOOK,
        foundingDeadlines: [
          deadline("overdue", "2026-11-19"),
          deadline("today", "2026-11-20"),
          deadline("soon", "2026-11-23"),
        ],
      };
      const filings = step(buildFirstMonthGuide(facts, EMPTY, today), "filings");
      expect(filings.deadlines.map((item) => [item.statusText, item.status])).toEqual([
        ["期限切れ", "overdue"],
        ["今日まで", "today"],
        ["あと 3 日", "soon"],
      ]);
      expect(filings.moreDeadlines).toBe(0);
    });

    it("is done when every founding deadline is completed", () => {
      const facts: FirstMonthFacts = {
        ...NEW_BOOK,
        foundingDeadlines: [deadline("a", "2026-12-01", true), deadline("b", "2027-01-02", true)],
      };
      const filings = step(buildFirstMonthGuide(facts, EMPTY, today), "filings");
      expect(filings).toMatchObject({
        done: true,
        doneBy: "auto",
        deadlines: [],
        moreDeadlines: 0,
        noDeadlinesYet: false,
      });
    });

    it("can be checked by hand while deadlines are open", () => {
      const facts: FirstMonthFacts = {
        ...NEW_BOOK,
        foundingDeadlines: [deadline("a", "2026-12-01")],
      };
      const filings = step(buildFirstMonthGuide(facts, checked("filings"), today), "filings");
      expect(filings).toMatchObject({ done: true, doneBy: "manual" });
    });
  });
});

describe("readSetupGuideState", () => {
  it("reads a stored state", () => {
    expect(
      readSetupGuideState({
        checked: { stripe: { at: "2026-11-15T01:00:00.000Z", by: "owner@example.com" } },
        shownAt: "2026-11-21T00:00:00.000Z",
      }),
    ).toEqual({
      checked: { stripe: { at: "2026-11-15T01:00:00.000Z", by: "owner@example.com" } },
      shownAt: "2026-11-21T00:00:00.000Z",
    });
  });

  it("reads null and broken values as nothing checked, without throwing", () => {
    for (const value of [null, undefined, "checked", 42, [], { checked: "all" }, { shownAt: 1 }]) {
      expect(readSetupGuideState(value)).toEqual({ checked: {}, shownAt: null });
    }
  });

  it("ignores unknown keys and broken checks", () => {
    expect(
      readSetupGuideState({
        checked: {
          payroll: { at: "2026-11-15T01:00:00.000Z", by: "owner@example.com" },
          partners: { at: "2026-11-15T01:00:00.000Z" },
          import: "yes",
          recurring: { at: "2026-11-16T01:00:00.000Z", by: "owner@example.com", extra: true },
        },
        shownAt: null,
        other: 1,
      }),
    ).toEqual({
      checked: { recurring: { at: "2026-11-16T01:00:00.000Z", by: "owner@example.com" } },
      shownAt: null,
    });
  });
});
