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
import { canHandlePayroll } from "../users";
import type { CalendarEntry } from "../calendar-rules";
import type { Feature } from "./types";
import { enabledFeatures, featureColumns } from "../company-features";
import { isPayrollCalendarItem } from "../payroll-privacy";

import { fromDbDate, toDbDate } from "../dates";

import { calendarVisible, deadlinePath, PAYROLL_FILING_KEYS } from "../calendar-visibility";

import type { ActionItem, ActionOptions } from "../action-center";

export const calendarDeadlines: Pick<Feature, "calendar" | "calendarSources"> = {
  calendarSources(_db, user, enabled) {
    return (user.role === "owner" || user.role === "accountant") &&
      (enabled.books || enabled.payroll || enabled.payables)
      ? ["deadlines"]
      : [];
  },
  async calendar(db, { user, from, to }) {
    const enabled = enabledFeatures(
      await db.company.findFirst({ orderBy: { createdAt: "asc" }, select: featureColumns }),
    );
    const payrollDetail = enabled.payroll && canHandlePayroll(user);
    const rows = await db.calendarItem.findMany({
      where: {
        completedAt: null,
        dueDate: { gte: toDbDate(from), lte: toDbDate(to) },
        kind: { in: ["filing", "payment", "notification"] },
        AND: [await calendarVisible(db)],
      },
      select: {
        id: true,
        kind: true,
        title: true,
        dueDate: true,
        fiscalYearId: true,
        ruleKey: true,
        note: true,
      },
    });
    const visible = rows.filter((row) => {
      if (serviceContractCalendarHref(row.ruleKey)) return enabled.payables;
      if (
        row.ruleKey &&
        (PAYROLL_FILING_KEYS.includes(row.ruleKey) ||
          row.ruleKey.startsWith("payroll.") ||
          row.ruleKey.startsWith(LABOR_INSURANCE_FILING_PREFIX))
      )
        return payrollDetail;
      return enabled.books && visibleDeadline(row, payrollDetail);
    });
    const items = await deadlineActions(
      db,
      visible,
      { books: enabled.books, payrollDetail },
      new Map(),
      new Set(),
      new Set(),
    );
    const byId = new Map(visible.map((row) => ["deadline:" + row.id, row]));
    return items.flatMap((item): CalendarEntry[] => {
      const row = byId.get(item.key);
      if (!row || !item.href) return [];
      const contract = serviceContractCalendarHref(row.ruleKey);
      const date = fromDbDate(row.dueDate);
      return [
        {
          uid: item.key,
          source: "deadlines",
          title: contract ? "契約の期限" : row.kind === "payment" ? "納付期限" : "届出期限",
          name: row.title,
          startsOn: date,
          endsOn: date,
          path: item.href,
        },
      ];
    });
  },
};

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
