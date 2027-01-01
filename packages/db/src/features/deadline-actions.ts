import { addDays, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "../audit";
import { serviceContractCalendarHref } from "../contract-calendar";
import {
  laborRenewalHref,
  showLaborRenewals,
  LABOR_INSURANCE_FILING_PATH,
  LABOR_INSURANCE_FILING_PREFIX,
} from "../labor-insurance";
import {
  ELECTRONIC_BOOKS_NOTICE_HREF,
  ELECTRONIC_BOOKS_NOTICE_KEY,
  DEADLINE_WINDOW_DAYS,
  filingCalendarSection,
  FILING_PREPARATION_KEYS,
  visibleDeadline,
  laborNoticeCalendarHref,
} from "../calendar";
import { isPayrollCalendarItem } from "../payroll-privacy";

import { fromDbDate, toDbDate } from "../dates";

import { calendarVisible, deadlinePath } from "../calendar-visibility";

import type { ActionItem, ActionOptions } from "../action-center";

export async function loadDeadlines(db: Db, today: CalendarDate) {
  return db.calendarItem.findMany({
    where: {
      completedAt: null,
      AND: [
        await calendarVisible(db),
        {
          OR: [
            { dueDate: { lte: toDbDate(addDays(today, DEADLINE_WINDOW_DAYS)) } },
            { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
            {
              ruleKey: { in: FILING_PREPARATION_KEYS },
              dueDate: { lte: toDbDate(addDays(today, 30)) },
            },
          ],
        },
      ],
    },
    select: {
      id: true,
      title: true,
      dueDate: true,
      note: true,
      fiscalYearId: true,
      ruleKey: true,
    },
  });
}

export async function deadlineActions(
  db: Db,
  deadlines: Awaited<ReturnType<typeof loadDeadlines>>,
  options: ActionOptions,
  byId: ReadonlyMap<string, { no: number }>,
  actionableContracts: Set<string>,
  outgoingTargets: Set<string>,
) {
  const items: ActionItem[] = [];
  const enabled = options.books === true;
  const renewals = await showLaborRenewals(db, deadlines);
  for (const item of deadlines) {
    if (!visibleDeadline(item, options.payrollDetail)) continue;
    if (item.ruleKey && outgoingTargets.has(`payroll_tax:${item.id}`)) continue;
    const contractHref = serviceContractCalendarHref(item.ruleKey);
    if (contractHref && actionableContracts.has(contractHref.split("#")[0]!)) continue;
    const dueDate = fromDbDate(item.dueDate);
    const labor = item.ruleKey?.startsWith(LABOR_INSURANCE_FILING_PREFIX);
    const payroll = isPayrollCalendarItem(item);
    const renewal = laborRenewalHref(item.ruleKey);
    if (renewal && !renewals) continue;
    const noticeHref = laborNoticeCalendarHref(item.ruleKey);
    const company = item.ruleKey === ELECTRONIC_BOOKS_NOTICE_KEY;
    const filing = filingCalendarSection(item.ruleKey);
    const year = item.fiscalYearId && byId.get(item.fiscalYearId);
    const filingHref =
      filing && year
        ? `/closing?tab=year-end&year=${year.no}#filing-${filing === "interim" ? "interim" : "procedure"}`
        : null;
    const href =
      renewal ??
      filingHref ??
      (company
        ? ELECTRONIC_BOOKS_NOTICE_HREF
        : (noticeHref ??
          (labor
            ? LABOR_INSURANCE_FILING_PATH
            : (contractHref ?? (payroll ? "/payroll#payments" : null)))));
    items.push({
      key: `deadline:${item.id}`,
      kind: "deadline",
      category: "deadline",
      date: dueDate,
      dueDate,
      title: item.title,
      detail: item.note,
      status: "未完了",
      label: renewal
        ? "年度更新を開く"
        : filingHref
          ? "申告を開く"
          : company
            ? "届出を記録"
            : noticeHref
              ? "通知書を開く"
              : labor
                ? "届出を開く"
                : payroll
                  ? "給与を開く"
                  : contractHref
                    ? "契約を開く"
                    : "完了にする",
      ...(payroll && !options.payrollDetail
        ? { label: "給与を扱う人が確かめます" }
        : href
          ? { href }
          : {
              calendarId: item.id,
              ...(enabled ? { href: `${deadlinePath(enabled)}#deadline-${item.id}` } : {}),
            }),
    });
  }
  return items;
}
