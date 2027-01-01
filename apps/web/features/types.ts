import type { SelfServiceHeader } from "@/app/me/header";
import type { ComponentType, ReactNode } from "react";
import type {
  PrismaClient,
  Db,
  SetupProgress,
  todayInJapan,
  getCompanyFeatures,
} from "@niho-finance/db";
import type { NavItem, NavFeatures, MoreGroup, MoreItem } from "@/components/app-shell/nav-paths";
import type { loadActions } from "@/lib/actions";
import type { loadShell } from "@/lib/shell";
import type { JobContext, JobSummary } from "@/lib/jobs/run";
import type { WizardStep } from "@/app/setup/steps";
import type { ActionDetailsProps } from "@/app/(app)/actions/page";

export interface Feature {
  routes?: readonly string[];
  CompanySettings?: ComponentType;
  Profile?: ComponentType<{ Header: typeof SelfServiceHeader }>;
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
  setup?: {
    Page: ComponentType<{ step: WizardStep; progress: SetupProgress; prisma: PrismaClient }>;
    steps: readonly { step: WizardStep; slug: string; label: string }[];
  };
  DepositEvidence?: ComponentType<{ initialOpen: boolean }>;
  actionDetails?: ComponentType<ActionDetailsProps>;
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
