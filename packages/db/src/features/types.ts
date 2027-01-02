import type { AccountGroup, JournalEntryInput, Money } from "@niho-finance/ledger";
import type { ActorOptions } from "../actor-types";
import type { StoredJournalEntry, PostedSimpleEntry } from "../journal-types";
import type { FiscalYear } from "../prisma";
import type { ExpenseClaimSubmitInput } from "../schemas/expenses";
import type { SimpleEntryFormInput } from "../schemas/entries";
import type { expenseScheduleSchema } from "../schemas/schedules";
import type { ReopenStatementInput } from "../schemas/statements";
import type { ReopenResult } from "../reopen-result";
import type { OutgoingAllocation, WithdrawalPayment } from "../outgoing-allocations";
import type { z } from "zod";
import type { TransferSource } from "../transfer-types";
import type { BackupTrialBalance } from "../backup";
import type { InvoiceItemValues, InvoiceListRow } from "../invoice-types";
import type { SeedResult } from "../seed";
import type { CalendarDate, OrderQuantity } from "@niho-finance/ledger";
import type { ActionItem, ActionOptions } from "../action-center";
import type { Db } from "../audit";
import type { CompanyFeatureKey } from "../company-features";
import type { SetupProgress } from "../setup";
import type { Tx } from "../transaction";
import type { CalendarEntry, CalendarSource } from "../calendar-rules";
import type { enabledFeatures } from "../company-features";
import type { User } from "../prisma";
import type { canHandleCustomers } from "../users";

export type AttendanceRange = {
  from: CalendarDate;
  to: CalendarDate;
  employeeId?: string;
  schedule?: boolean;
};
export type AttendanceDays = {
  schedule?: { employeeId: string; date: CalendarDate; scheduled: boolean }[];
  employees: { id: string; name: string }[];
  days: {
    employeeId: string;
    date: CalendarDate;
    minutes: number | null;
    state: "finished" | "working" | "leave" | "problem";
  }[];
};
export type DealLabour = {
  months: { dealId: string; month: string; minutes: number; cost: bigint | null }[];
  plans: {
    dealId: string;
    plannedMinutes: number | null;
    isOpen: boolean | null;
    revision: number;
    plannedCost: bigint | null;
  }[];
  currentRate: bigint | null;
};
export type ClaimDeal = { id: string; title: string; customer: string };
export interface ClaimDeals {
  list(db: Db): Promise<ClaimDeal[] | null>;
  names(db: Db, ids: string[]): Promise<ClaimDeal[]>;
  /** 仕訳を登録する前に呼ぶ。付けられる案件が無ければ null。 */
  lock(tx: Tx, dealIds: string[], actor: string): Promise<string | null>;
  attach(
    tx: Tx,
    input: { dealId: string; entryId: string; actor: string; userId: string },
  ): Promise<void>;
}
export type OrderConnection = {
  orderId: string | null;
  sourceIds: string[];
};
export interface OrderDocuments {
  lock(tx: Tx, connection: OrderConnection): Promise<void>;
  check(
    tx: Tx,
    connection: OrderConnection,
    doc: {
      id?: string;
      docType: string;
      lines: { kind: string; quantity?: bigint; orderLineId?: string }[];
    },
  ): Promise<void>;
  quoteOrder(db: Db, id: string): Promise<string | null>;
  orderedQuotes(db: Db): Promise<Map<string, string>>;
  quantities(
    db: Db,
    ids: string[],
    type: "delivery" | "invoice",
    excludeId?: string,
  ): Promise<OrderQuantity[]>;
}

export type CalendarUser = Pick<
  User,
  "id" | "email" | "role" | "employeeId" | "customerAccess" | "payrollAccess"
> & {
  employee: { kind: string; hiredOn: Date | null } | null;
};

export type CalendarContext = {
  user: CalendarUser;
  sources: CalendarSource[];
  from: CalendarDate;
  to: CalendarDate;
  today: CalendarDate;
};

export type BillingRow = {
  id: string;
  type: "invoice" | "manual";
  number: string | null;
  title: string | null;
  partnerId: string;
  partnerName: string;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  paidOn: CalendarDate | null;
  total: bigint;
  balance: bigint;
  status: "draft" | "issued" | "sent" | "paid" | "void";
  queue: "draft" | "overdue" | "receivable" | "paid" | null;
  approvalPending?: boolean;
  unsent: boolean;
};
export type BillingDocuments = {
  rows: BillingRow[];
  recurring: {
    id: string;
    partnerId: string;
    name: string;
    scheduleLabel: string;
    total: bigint | null;
    nextDate: CalendarDate | null;
  }[];
};
export type CustomerBilling = {
  customer: { id: string; name: string; revision: number };
  today: CalendarDate;
  partnerId: string | null;
  partners: { id: string; name: string; isActive: boolean; linkedCustomer?: string }[];
  deals: { id: string; title: string }[];
  rows: (BillingRow & { deals: string[]; showRecipient: boolean })[];
  recurring: BillingDocuments["recurring"];
  /** 未請求のある案件。 */
  unbilled: { id: string; title: string; amount: bigint }[];
  totals: {
    billed: bigint;
    paid: bigint;
    unpaid: bigint;
    overdue: bigint;
    unbilled: bigint | null;
  };
};
export interface Feature {
  calendarSources?(
    db: Db,
    user: CalendarUser,
    enabled: ReturnType<typeof enabledFeatures>,
    today: CalendarDate,
  ): CalendarSource[] | Promise<CalendarSource[]>;
  calendar?(this: void, db: Db, context: CalendarContext): Promise<CalendarEntry[]>;
  billingDocuments?(
    this: void,
    db: Db,
    input: { partnerIds: string[]; invoiceIds: string[]; today: CalendarDate },
  ): Promise<BillingDocuments>;
  orderDocuments?: OrderDocuments;
  draftInvoice?(
    this: void,
    tx: Tx,
    input: {
      partnerId: string;
      title: string;
      issueDate: CalendarDate;
      revenueDate: CalendarDate;
      lines: { date: CalendarDate; name: string; unitPrice: bigint }[];
    },
    options: ActorOptions,
  ): Promise<{ id: string }>;
  claimDeals?: ClaimDeals;
  attendanceDays?(this: void, db: Db, range: AttendanceRange): Promise<AttendanceDays>;
  payAverage?(
    this: void,
    db: Db,
  ): Promise<{ rate: bigint; months: number; people: number; excluded: number } | null>;
  dealLabour?(this: void, db: Db): Promise<DealLabour | null>;
  saveDealHours?(
    this: void,
    tx: Tx,
    dealId: string,
    input: unknown,
    options: { actor: string },
  ): Promise<void>;
  accountEtaxCode?: (db: Db, group: AccountGroup, code: string | null) => Promise<string | null>;
  partnerInvoices?: (db: Db, partnerId: string) => Promise<number>;
  payableNotices?: {
    list(
      db: Db,
      today: CalendarDate,
    ): Promise<
      {
        kind: "document";
        id: string;
        partnerId: string;
        partnerName: string;
        title: string;
        due: CalendarDate | null;
        amount: Money;
      }[]
    >;
    values(
      db: Db,
      id: string,
      today: CalendarDate,
    ): Promise<{
      partnerId: string;
      title: string;
      due: CalendarDate | null;
      gross: Money;
      withheld: Money;
    } | null>;
  };
  bookExpenses?: {
    postSimpleEntryWithDocument(
      db: Db,
      input: SimpleEntryFormInput,
      documentId: string,
      options: ActorOptions,
    ): Promise<PostedSimpleEntry>;
    postExpensePayment(
      tx: Tx,
      year: FiscalYear,
      input: JournalEntryInput,
      schedules: readonly {
        schedule?: z.output<typeof expenseScheduleSchema> | undefined;
        accountId: string;
        taxCategoryCode: string;
        subAccountId?: string | null;
      }[],
      options: ActorOptions,
    ): Promise<StoredJournalEntry>;
    postExpenseWithAssetDecision(
      db: Db,
      input: SimpleEntryFormInput,
      value: unknown,
      options: ActorOptions & { documentId?: string },
    ): Promise<PostedSimpleEntry>;
    voidFixedAsset(
      db: Db,
      id: string,
      input: { reason: string },
      options: ActorOptions,
    ): Promise<unknown>;
    cancelExpenseWait(db: Db, id: string, reason: string, options: ActorOptions): Promise<void>;
    submitExpenseClaimForWait(
      db: Db,
      reference: { id: string; updatedAt: string },
      input: ExpenseClaimSubmitInput,
      options: ActorOptions,
    ): Promise<{ id: string; no: number }>;
  };
  statements?: {
    syncStripeWallet(
      db: Db,
      input: { walletId: string },
      options: ActorOptions,
    ): Promise<{ error: string | null; failedCount: number }>;
    cancelDepositAllocation(
      tx: Tx,
      journalEntryId: string,
      options: ActorOptions,
    ): Promise<boolean>;
    lockOutgoingAllocations(
      tx: Tx,
      statementId: string,
      entryId?: string,
    ): Promise<OutgoingAllocation[]>;
    cancelOutgoingAllocations(
      tx: Tx,
      targets: OutgoingAllocation[],
      reason: string,
      options: ActorOptions,
    ): Promise<Map<string, { id: string; no: number; entryDate: CalendarDate }>>;
    withdrawalPayments(db: Db, ids: string[]): Promise<Map<string, WithdrawalPayment[]>>;
    settleWalletTransactionWithEntry(
      tx: Tx,
      lineId: string,
      entryId: string,
      options: ActorOptions,
    ): Promise<void>;
    reopenWalletTransaction(
      db: Db,
      id: string,
      input: ReopenStatementInput,
      options: ActorOptions & { payrollDetail?: boolean },
    ): Promise<ReopenResult>;
  };
  transferSources?: readonly TransferSource[];
  keys?: readonly CompanyFeatureKey[];
  connectedWalletLabel?: string;
  /** What a restore must reproduce (`trial-balance.json`). */
  trialBalances?: (db: Db) => Promise<BackupTrialBalance[]>;
  seed?: (
    tx: Tx,
    companyId: string,
    existing: boolean,
    withoutEntries: boolean,
  ) => Promise<SeedResult>;
  invoiceItems?: (db: Db) => Promise<InvoiceItemValues[]>;
  invoices?: (db: Db, today: CalendarDate) => Promise<InvoiceListRow[]>;
  setup?: (
    db: Db,
    company: {
      booksEnabled: boolean;
      setupWalletsSkippedAt: Date | null;
      setupOpeningSkippedAt: Date | null;
    } | null,
  ) => Promise<SetupProgress>;
  actions?(
    db: Db,
    today: CalendarDate,
    options: ActionOptions,
  ): AsyncGenerator<ActionItem[] | undefined, ActionItem[] | void>;
  openWork?(db: Db): Promise<Partial<Record<CompanyFeatureKey, number>>>;
  /** Why this user may not download the full backup, which holds every row of this feature. */
  backupDenial?(db: Db, user: FeatureUser): Promise<string | null>;
  beforeEmployeeSave?(
    tx: Tx,
    change: { before: EmployeeDates | null; after: EmployeeDates; actor: string },
  ): Promise<void>;
  customerEraseCounts?(
    db: Db,
    input: { dealIds: string[] },
  ): Promise<{
    orders?: number;
    items?: number;
    hours?: number;
    documents?: number;
    entries?: number;
  }>;
  onCustomerErase?(
    tx: Tx,
    input: { dealIds: string[]; partnerIds: string[]; emails: string[] },
  ): Promise<void>;
  onDealRestore?(
    tx: Tx,
    change: { dealId?: string; customerId?: string; actor: string; userId: string },
  ): Promise<void>;
  onCompanyCreated?(tx: Tx, actor: string): Promise<void>;
  onSwitch?(
    tx: Tx,
    change: { companyId: string; key: CompanyFeatureKey; enabled: boolean; actor: string },
  ): Promise<void>;
}

type EmployeeDates = {
  id: string;
  name: string;
  kind: "employee" | "officer";
  hiredOn: CalendarDate | null;
  leftOn: CalendarDate | null;
};

export type FeatureUser = Parameters<typeof canHandleCustomers>[0];
