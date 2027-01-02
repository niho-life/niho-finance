import { calendarDeadlines } from "./deadline-actions";
import { features } from "./index";
import { listOpenPayables } from "../payables";
import { loadClaims, payableActions, claimActions } from "./payment-actions";
import { payableNotices } from "../payable-notices";
import { payableTransfers } from "../payable-transfers";
import { expenseTransfers } from "../expense-transfers";
import { trialBalancesForBackup } from "../backup-trial-balance";
import { seedAccounting } from "../seed-accounting";
import {
  expenseClosedPeriods,
  expenseReportHistory,
  expenseReportLines,
  isExpenseDateClosed,
} from "../expense-reports";
import { fromDbDate, toDbDate, todayInJapan } from "../dates";
import { addDays } from "@niho-finance/ledger";
import type { ActionItem } from "../action-center";
import type { Feature } from "./types";
import { accountingSetup } from "./accounting-setup";
import { listPayablesForCashflow } from "../payables";
import { listManualOpenTrades } from "../manual-trades";
import { listServiceContractActions } from "../service-contracts";
import { serviceContractCalendarHref, NOTICE_CALENDAR_PREFIX } from "../contract-calendar";
import { DEADLINE_WINDOW_DAYS } from "../deadline-window";
import { aiPayables, aiPayableTotal, aiExpenses } from "./ai-payables";
export const expenses: Feature = {
  aiTools: [aiPayables],
  aiOverview: aiPayableTotal,
  aiRequests: aiExpenses,
  ...calendarDeadlines,
  payableNotices,
  transferSources: [payableTransfers, expenseTransfers],
  keys: ["payables", "expenseRequests", "preapproval"],
  async *actions(db, today, options) {
    if (options.commentRole === "viewer") return;
    const items: ActionItem[] = [];
    // The first two rounds reserve the earlier matching and invoice rows.
    yield;
    yield;
    if (options.expenseApprovalActorId) {
      const preapprovals = await db.preapprovalRequest.findMany({
        where: { approverId: options.expenseApprovalActorId, status: "pending" },
        select: {
          id: true,
          title: true,
          plannedOn: true,
          estimatedAmount: true,
          claimant: { select: { name: true } },
        },
      });
      for (const request of preapprovals)
        items.push({
          key: `preapproval:${request.id}`,
          category: "payment",
          kind: "payment",
          date: fromDbDate(request.plannedOn),
          title: request.title,
          partner: request.claimant.name,
          amount: request.estimatedAmount,
          status: "事前申請の承認待ち",
          label: "事前申請を開く",
          href: `/me/preapprovals/${request.id}`,
        });
      const reports = await db.expenseReport.findMany({
        where: { approverId: options.expenseApprovalActorId, status: "pending" },
        select: {
          id: true,
          title: true,
          lines: true,
          history: true,
          createdAt: true,
          claimant: { select: { name: true } },
        },
      });
      for (const report of reports)
        items.push({
          key: `expense-approval:${report.id}`,
          kind: "payment",
          category: "payment",
          date: todayInJapan(
            new Date(
              expenseReportHistory(report.history)
                .filter((entry) => entry.action === "申請")
                .at(-1)?.at ?? report.createdAt,
            ),
          ),
          title: report.title,
          partner: report.claimant.name,
          amount: expenseReportLines(report.lines).reduce(
            (sum, line) => sum + BigInt(line.amount),
            0n,
          ),
          status: "承認待ち",
          label: "申請を開く",
          href: `/me/expenses/${report.id}?from=actions`,
        });
    }
    if (options.expenseApprovalActorId) {
      const requests = await db.paymentRequest.findMany({
        where: { approverId: options.expenseApprovalActorId, status: "pending" },
        select: {
          id: true,
          description: true,
          amount: true,
          submittedAt: true,
          createdAt: true,
          claimant: { select: { name: true } },
          partner: { select: { name: true } },
          document: { select: { partnerName: true } },
        },
      });
      for (const request of requests)
        items.push({
          key: `payment-request-approval:${request.id}`,
          kind: "payment",
          category: "payment",
          date: todayInJapan(request.submittedAt ?? request.createdAt),
          title: request.description,
          partner: request.partner?.name ?? request.document.partnerName ?? request.claimant.name,
          amount: request.amount,
          status: "承認待ち",
          label: "支払依頼を開く",
          href: `/me/payment-requests/${request.id}?from=actions`,
        });
    }
    if (options.showExpenseReportsToPay) {
      const periods = await expenseClosedPeriods(db);
      const pending = await db.expenseReport.findMany({
        where: { status: "pending" },
        select: { id: true, title: true, lines: true, claimant: { select: { name: true } } },
      });
      for (const report of pending) {
        if (
          !expenseReportLines(report.lines).some((line) =>
            isExpenseDateClosed(line.spentOn, periods),
          )
        )
          continue;
        items.push({
          key: `expense-closed:${report.id}`,
          kind: "payment",
          category: "payment",
          date: today,
          title: report.title,
          partner: report.claimant.name,
          status: "締め済みの利用日を含む申請",
          label: "申請を開く",
          href: `/me/expenses/${report.id}`,
        });
      }
      const payableReports = await db.expenseReport.findMany({
        where: { status: "payable" },
        select: {
          id: true,
          title: true,
          claimant: { select: { name: true } },
          claims: { select: { amount: true } },
        },
      });
      for (const report of payableReports)
        items.push({
          key: `expense-payment:${report.id}`,
          kind: "payment",
          category: "payment",
          date: today,
          title: report.title,
          partner: report.claimant.name,
          status: "支払待ち",
          label: "精算を開く",
          amount: report.claims.reduce((total, claim) => total + claim.amount, 0n),
          href: "/expenses?queue=claims",
        });
    }

    const withoutBooks = !features.some((feature) => feature.statements);
    const contractActions = withoutBooks
      ? (await listServiceContractActions(db, today)).map((item) => ({
          ...item,
          href: `${item.href}/notice`,
        }))
      : [];
    if (withoutBooks) {
      const [payables, claims] = await Promise.all([listOpenPayables(db, today), loadClaims(db)]);
      const outgoing = new Set<string>();
      items.push(
        ...(await payableActions(db, payables, outgoing)),
        ...claimActions(claims, outgoing),
        ...contractActions,
      );
    }
    yield items;
    if (withoutBooks) {
      const actionableContracts = new Set(
        contractActions.map((item) => item.href.replace(/\/notice$/, "")),
      );
      const deadlines = await db.calendarItem.findMany({
        where: {
          completedAt: null,
          fiscalYearId: null,
          ruleKey: { startsWith: NOTICE_CALENDAR_PREFIX },
          dueDate: { lte: toDbDate(addDays(today, DEADLINE_WINDOW_DAYS)) },
        },
        select: { id: true, title: true, note: true, dueDate: true, ruleKey: true },
      });
      yield deadlines.flatMap((item) => {
        const href = serviceContractCalendarHref(item.ruleKey);
        if (!href || actionableContracts.has(href.split("#")[0]!)) return [];
        const dueDate = fromDbDate(item.dueDate);
        return [
          {
            key: `deadline:${item.id}`,
            kind: "deadline" as const,
            category: "deadline" as const,
            date: dueDate,
            dueDate,
            title: item.title,
            detail: item.note,
            status: "未完了",
            label: "契約を開く",
            href: `${href.split("#")[0]}/notice`,
          },
        ];
      });
    }
  },
  setup: accountingSetup,
  seed: seedAccounting,
  trialBalances: trialBalancesForBackup,
  async openWork(db) {
    const [payables, manual, reports, requests, preapproval] = await Promise.all([
      listPayablesForCashflow(db),
      listManualOpenTrades(db, "payable"),
      db.expenseReport.count({ where: { status: { in: ["pending", "returned", "payable"] } } }),
      db.paymentRequest.count({ where: { status: { in: ["pending", "returned"] } } }),
      db.preapprovalRequest.count({ where: { status: { in: ["pending", "returned"] } } }),
    ]);
    return {
      payables: payables.length + manual.length,
      expenseRequests: reports + requests + preapproval,
      preapproval,
    };
  },
};
