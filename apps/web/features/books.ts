import { partnerBookDetails } from "@/app/(app)/settings/partners/[id]/books";
import { postOpeningEntries, previewOpeningEntries } from "@niho-finance/db";
import { BookSetupContent } from "@/app/setup/book-setup";
import { DepositList } from "@/app/(app)/receivables/deposit-list";
import { WaitingExpensesPage } from "@/app/(app)/expenses/waiting/waiting";
import { ApplyDepositPage } from "@/app/(app)/invoices/apply/deposit";
import { companyBookSettings } from "@/app/(app)/settings/company/books";
import { BookVisibility } from "@/lib/niho-app/book-visibility";
import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { completeCalendarItemAction, reopenCalendarItemAction } from "@/app/(app)/calendar/actions";
import { BooksActions } from "./books-actions";
import { DepositEvidence } from "@/app/(app)/actions/deposit-evidence";
import { booksHome } from "./books-home";
import { booksSettings } from "./books-settings";
import { booksNav } from "./books-nav";
import { accountingSetup } from "./accounting-setup";
import { BooksSearch } from "./books-search";
import { loadCurrentFiscalYear, captureCashPlanMonthStart } from "@niho-finance/db";
import { backupBook } from "@/lib/jobs/backup-book";
import type { Feature } from "./types";
import {
  booksEnabled,
  settleAfterImport,
  syncAllBankWallets,
  syncAllStripeWallets,
} from "@niho-finance/db";
import { runAllNihoAppSync } from "@/lib/niho-app/sync";
import { getNtaLookup } from "@/lib/reader/config";
import { importEvidenceMailInbox } from "@/lib/evidence-mail/inbox";
import { createRegistryCheckJob } from "@/lib/registry/job";
import { bankSyncFinished, handleBankSyncJob, type BankSyncJobBody } from "@/lib/jobs/bank-sync";
import { calendarNotifyJob } from "@/lib/jobs/calendar-notify";
import { scheduledDocumentMailJob } from "@/lib/jobs/document-mail";
import { evidenceStagingJob } from "@/lib/jobs/evidence-staging";
import { type JobContext, type JobSummary } from "@/lib/jobs/run";
import { stripeSyncFinished } from "@/lib/jobs/stripe-sync-result";
import { handleStripeSyncJob, type StripeSyncJobBody } from "@/lib/jobs/stripe-sync";

import { invoicePdfsJob } from "./invoice-pdfs";
import { CreateMenu } from "@/components/app-shell/create-menu";
import { SearchLauncher } from "@/components/app-shell/search/search-launcher";
import { booksJob } from "@/lib/books-jobs";

async function runHandler(
  route: string,
  context: JobContext,
  principal: string,
): Promise<JobSummary | undefined> {
  if (booksJob(route) && !(await booksEnabled(context.prisma))) return { skipped: true };
  switch (route) {
    case "invoice-pdfs":
      return invoicePdfsJob(context);
    case "calendar":
      return calendarNotifyJob(context);
    case "document-mail":
      return scheduledDocumentMailJob(context);
    case "evidence-mail":
      return importEvidenceMailInbox(context);
    case "evidence-staging":
      return evidenceStagingJob(context);
    case "bank-sync": {
      const response = await handleBankSyncJob(
        new Request("https://jobs.internal/api/jobs/bank-sync", { method: "POST" }),
        {
          verify: () => Promise.resolve({ ok: true, principal }),
          sync: (actor) =>
            syncAllBankWallets(context.prisma, {
              actor,
              now: context.startedAt,
              afterImport: settleAfterImport,
            }),
        },
      );
      const result = bankSyncFinished(response.status, (await response.json()) as BankSyncJobBody);
      return { ok: result.ok, ...result.fields };
    }
    case "stripe-sync": {
      const response = await handleStripeSyncJob(
        new Request("https://jobs.internal/api/jobs/stripe-sync", { method: "POST" }),
        {
          verify: () => Promise.resolve({ ok: true, principal }),
          sync: (actor) =>
            syncAllStripeWallets(context.prisma, {
              actor,
              now: context.startedAt,
              afterImport: settleAfterImport,
            }),
        },
      );
      const result = stripeSyncFinished(
        response.status,
        (await response.json()) as StripeSyncJobBody,
      );
      return { ok: result.ok, ...result.fields };
    }
    case "niho-app-sync": {
      try {
        const outcomes = await runAllNihoAppSync(context.prisma, principal);
        const failed = outcomes.filter((outcome) => outcome.error).length;
        return { ok: failed === 0, wallets: outcomes.length, failed };
      } catch {
        return { ok: false, error: "同期を完了できませんでした" };
      }
    }
    case "registry-check": {
      const lookup = getNtaLookup();
      if (!lookup) return { skipped: true };
      return createRegistryCheckJob({ lookup: () => lookup })(context);
    }
  }
  return undefined;
}

export const books: Feature = {
  partnerBookDetails,
  actionDetails: BooksActions,
  completeCalendarItem: completeCalendarItemAction,
  reopenCalendarItem: reopenCalendarItemAction,
  DepositEvidence,
  nav: booksNav,
  home: ({ books, ...props }) => (books ? booksHome(props) : Promise.resolve(null)),
  settings: booksSettings,
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  WaitingExpenses: WaitingExpensesPage,
  DepositList,
  ApplyDeposit: ApplyDepositPage,
  companyBookSettings,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  bookSetup: {
    Content: BookSetupContent,
    postOpeningEntries,
    previewOpeningEntries,
    accounts: { step: "accounts", slug: "accounts", label: "勘定科目" },
    opening: { step: "opening", slug: "opening", label: "開始仕訳" },
  },
  search: BooksSearch,
  fiscalYearNo: async (db, today) => (await loadCurrentFiscalYear(db, today))?.no,
  Visibility: BookVisibility,
  captureCashPlanMonthStart,
  backupBook,
  jobs: [
    "invoice-pdfs",
    "calendar",
    "document-mail",
    "evidence-mail",
    "evidence-staging",
    "bank-sync",
    "stripe-sync",
    "niho-app-sync",
    "registry-check",
  ],
  CreateMenu,
  SearchLauncher,
  runHandler,
  getNtaLookup,
};
