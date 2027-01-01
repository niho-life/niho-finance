import type { ActionItem, CalendarGroup } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";

export interface NextDeadline {
  key: string;
  title: string;
  dueDate: CalendarDate;
  href: string;
}

/**
 * The three earliest open deadlines. An unconfirmed 給与 is one of them although the calendar has no
 * row for it: 納付 deadlines come into being only when it is confirmed.
 */
export function nextDeadlines(
  groups: readonly CalendarGroup[],
  actions: readonly ActionItem[],
  books = true,
): NextDeadline[] {
  const calendar = groups.flatMap(({ open }) =>
    open.map(({ id, title, dueDate, managedBy }) => ({
      key: id,
      title: managedBy === "company" ? "優良な電子帳簿の届出（任意）" : title,
      dueDate,
      href: `/calendar#deadline-${id}`,
    })),
  );
  const payroll = actions.flatMap(({ key, title, dueDate, href }) =>
    key.startsWith("unconfirmed-payroll:") && dueDate && href
      ? [{ key, title: `${title}の確定`, dueDate, href }]
      : [],
  );
  const visible = books
    ? calendar
    : actions.flatMap(({ key, title, dueDate, href }) =>
        key.startsWith("deadline:") && dueDate && href ? [{ key, title, dueDate, href }] : [],
      );
  return [...visible, ...payroll]
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, "ja"))
    .slice(0, 3);
}
