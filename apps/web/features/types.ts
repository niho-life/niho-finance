import type { SalesQuery } from "@/lib/sales-query";
import type { SelfServiceHeader } from "@/app/me/header";
import type { ComponentType, ReactNode } from "react";
import type {
  ExpenseReportActor,
  OpeningInput,
  OpeningPreview,
  PrismaClient,
  Db,
  SetupProgress,
  todayInJapan,
  getCompanyFeatures,
  getCompany,
  canHandleDealProfit,
  ReadDocumentDeal,
  ReadOrderInput,
  SaveWithDeal,
  DealTarget,
  CustomerBilling,
  DealProfitDetail,
} from "@niho-finance/db";
import type { NavItem, NavFeatures, MoreGroup, MoreItem } from "@/components/app-shell/nav-paths";
import type { loadActions } from "@/lib/actions";
import type { loadShell } from "@/lib/shell";
import type { JobContext, JobSummary } from "@/lib/jobs/run";
import type { WizardStep } from "@/app/setup/steps";
import type { ActionDetailsProps } from "@/app/(app)/actions/page";
import type { ActionFilter } from "@/lib/action-center-view";

type SearchPageProps = {
  params: Promise<Record<string, never>>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export type PartnerBookProps = {
  id: string;
  aliases: readonly { id: string; name: string }[];
};

/** 顧客の画面に出す分。古い入金済みは展開して表示する。 */
export type CustomerBillingView = Omit<CustomerBilling, "unbilled"> & {
  more: boolean;
  remaining: CustomerBilling["rows"];
  unbilled: { id: string; title: string; amount: bigint; href: string }[];
};
export type BillingControlsProps = {
  data: CustomerBillingView;
  selected: string;
  PartnerPicker: Feature["PartnerPicker"];
};
export type ApplicationRow = {
  id: string;
  title: string;
  kind: string;
  date: Date;
  updatedAt: Date;
  label: string;
  href: string;
  total: bigint | null;
  detail: string | null;
  applicant: string | null;
};
export interface Feature {
  applications?: (
    db: Db,
    user: ExpenseReportActor,
  ) => Promise<{
    own: ApplicationRow[];
    waiting: ApplicationRow[];
    starts: { label: string; href: string }[];
    /** Where someone who may see the requests of others finds them. */
    list: { label: string; href: string } | null;
  }>;

  billingView?: {
    Headline: ComponentType<{ totals: CustomerBilling["totals"] }>;
    Section: ComponentType<{
      data: CustomerBillingView;
      selected: string;
      Controls: ComponentType<BillingControlsProps>;
      PartnerPicker: Feature["PartnerPicker"];
    }>;
    Amounts: ComponentType<{ totals: CustomerBilling["totals"] }>;
    Status: ComponentType<{
      row: CustomerBilling["rows"][number];
      today: CustomerBilling["today"];
      showBalance?: boolean;
    }>;
  };
  customerBilling?: (
    db: Db,
    customerId: string,
    view: NonNullable<Feature["billingView"]>,
    PartnerPicker: Feature["PartnerPicker"],
  ) => Promise<{
    headline: ReactNode;
    data: CustomerBillingView;
    Section: NonNullable<Feature["billingView"]>["Section"];
    Controls: ComponentType<BillingControlsProps>;
    PartnerPicker: Feature["PartnerPicker"];
  } | null>;
  dealBilling?: (
    db: Db,
    dealId: string,
    view: NonNullable<Feature["billingView"]>,
  ) => Promise<{
    result: DealProfitDetail | null;
    billing: { summary: ReactNode; details: Record<string, ReactNode> } | null;
  }>;
  PartnerPicker?: ComponentType<{
    id: string;
    partners: readonly { id: string; name: string; isActive: boolean }[];
    selectedId: string;
    freeName: string;
    onSelect: (id: string) => void;
    onCreated: (partner: { id: string; name: string; isActive: boolean }) => void;
  }>;
  partnerBookDetails?: (
    props: PartnerBookProps,
  ) => Promise<{ before: ReactNode; after: ReactNode }>;
  PaymentsPage?: ComponentType<SearchPageProps>;
  supplierDocuments?: {
    SupplierDocumentsPage: ComponentType<{
      type: "purchase-order" | "payment-notice";
      params: Record<string, string | string[] | undefined>;
    }>;
    ExpenseDocumentTabs: ComponentType<{
      active: "payments" | "purchase-order" | "payment-notice";
    }>;
    NewPurchasePayablePage: ComponentType<
      Omit<SearchPageProps, "params"> & { params: Promise<{ id: string }> }
    >;
  };
  hasIssueRequestEntry?: (userId: string) => Promise<boolean>;
  notificationPaths?: readonly string[];
  customerTab?: {
    key: "hours" | "orders";
    feature: "hours" | "dealProfit";
    label: string;
    href: string;
    visible: (enabled: boolean, user: Parameters<typeof canHandleDealProfit>[0]) => boolean;
  };
  dealProfit?: {
    orderInput: ReadOrderInput;
    loadDocumentDeal: ReadDocumentDeal;
    saveWithDeal: SaveWithDeal;
    DealPanel: (props: DealTarget) => Promise<ReactNode>;
    visible: (enabled: boolean, user: Parameters<typeof canHandleDealProfit>[0]) => boolean;
    prefix: string;
    DealList: (props: { query: Record<string, string | undefined> }) => Promise<ReactNode>;
  };
  routes?: readonly string[];
  actionCategories?: readonly ActionFilter[];
  companyBookSettings?: (
    prisma: PrismaClient,
    company: Awaited<ReturnType<typeof getCompany>>,
  ) => Promise<{ localTax: ReactNode; filing: ReactNode; guide: ReactNode }>;
  CompanySettings?: ComponentType;
  CalendarSettings?: ComponentType;
  Profile?: ComponentType<{ Header: typeof SelfServiceHeader }>;
  EmployeeBankSettings?: ComponentType<{ employeeId: string }>;
  ExportSettings?: ComponentType<PageProps<"/settings/export">>;
  exportDownload?: (request: Request) => Promise<Response>;

  nav?: {
    main?: readonly NavItem[];
    resolve?: <T extends NavItem | MoreGroup>(item: T, features: NavFeatures) => readonly T[];
    personFirst?: boolean;
    payroll?: {
      sections: readonly (Pick<NavItem, "label" | "href"> & { key: string })[];
      settings: string;
    };
    more?: MoreGroup;
    viewer?: readonly NavItem[];
    tab?: NavItem;
    evidence?: NavItem;
    withoutBooks?: NavItem;
    closingTabs?: readonly (MoreItem & { key: string })[];
    morePaths?: readonly string[];
    selfService?: readonly {
      href: string;
      label: string;
      enabled: boolean;
      match?: readonly string[];
      requiresEmployee?: boolean;
      requiresYearEndRequest?: boolean;
    }[];
  };
  home?: (props: {
    shell: Awaited<ReturnType<typeof loadShell>>;
    actions: Awaited<ReturnType<typeof loadActions>>;
    actionMetric: ReactNode;
    books: boolean;
  }) => Promise<ReactNode>;
  settings?: (
    prisma: PrismaClient,
    features: Awaited<ReturnType<typeof getCompanyFeatures>>,
  ) => Promise<{
    companyName?: string | null;
    sections: readonly {
      group: "company" | "partners" | "payments" | "records";
      label: string;
      href: string;
      summary: string;
      booksOnly?: boolean;
    }[];
  }>;
  bookSetup?: {
    Content: ComponentType<{
      step: WizardStep;
      progress: SetupProgress;
      prisma: PrismaClient;
      moving: boolean;
      showBalance?: boolean;
    }>;
    postOpeningEntries(db: Db, input: OpeningInput, options: { actor: string }): Promise<unknown>;
    previewOpeningEntries(db: Db, input: OpeningInput): Promise<OpeningPreview>;
    accounts: { step: "accounts"; slug: string; label: string };
    opening: { step: "opening"; slug: string; label: string };
  };
  setup?: {
    Page: ComponentType<{
      handover?: boolean;
      showBalance?: boolean;
      step: WizardStep;
      progress: SetupProgress;
      prisma: PrismaClient;
    }>;
    steps: readonly { step: WizardStep; slug: string; label: string }[];
  };
  WaitingExpenses?: ComponentType<SearchPageProps>;
  DepositList?: ComponentType<{ prisma: Db; query: SalesQuery }>;
  ApplyDeposit?: ComponentType<SearchPageProps>;
  DepositEvidence?: ComponentType<{ initialOpen: boolean }>;
  actionDetails?: ComponentType<ActionDetailsProps>;
  completeCalendarItem?: ActionDetailsProps["completeCalendarItem"];
  reopenCalendarItem?: ActionDetailsProps["reopenCalendarItem"];
  search?: ComponentType<PageProps<"/search">>;
  fiscalYearNo?: (
    db: PrismaClient,
    today: ReturnType<typeof todayInJapan>,
  ) => Promise<number | undefined>;
  hasAttendanceApprovals?: () => Promise<boolean>;
  hasLeaveApprovals?: () => Promise<boolean>;
  CreateMenu?: ComponentType<{ books: boolean; variant: "sidebar" | "tab" }>;
  SearchLauncher?: ComponentType;
  runHandler?: (
    route: string,
    context: JobContext,
    principal: string,
  ) => Promise<JobSummary | undefined>;
  jobs?: readonly string[];
  getNtaLookup?: () => unknown;
  Visibility?: ComponentType<{ children: ReactNode }>;
  /** `book/` of the daily backup, read in the same view as the snapshot. */
  backupBook?: (
    db: Db,
    now: Date,
  ) => Promise<{ path: string; content: string | Uint8Array; contentType: string }[]>;
  hasAssignedContracts?: (userId: string) => Promise<boolean>;
  noticeKind?: (kind: string) => boolean;
  visibleNotices?: (
    db: Db,
    recipientId: string,
    kind: string,
    ids: readonly (string | null)[],
    deliveryId: string,
  ) => Promise<{ id: string; detail: string }[]>;
  notify?: (db: PrismaClient, startedAt: Date) => Promise<void>;
  payrollNotices?: {
    activePayrollNoticeIds: (
      db: PrismaClient,
      recipientId: string,
      ids: readonly (string | null)[],
      now: Date,
    ) => Promise<string[]>;
    activeLaborNoticeIds: (
      db: PrismaClient,
      recipientId: string,
      ids: readonly (string | null)[],
    ) => Promise<string[]>;
  };
  captureCashPlanMonthStart?: (db: PrismaClient, now: Date) => Promise<boolean>;
}
