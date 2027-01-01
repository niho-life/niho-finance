import { effectiveBooks } from "./company-features";
import { FEE_WITHHOLDING_CALENDAR_PREFIX } from "@niho-finance/ledger";
import type { Db } from "./audit";
import type { Prisma } from "./prisma";

export function deadlinePath(books: boolean) {
  return books ? "/closing?tab=deadlines" : "/actions";
}

export const ASSESSMENT_KEY = "annual.withholding-special-jul";

const feeCalendarVisible = {
  OR: [
    { ruleKey: null },
    { ruleKey: { not: { startsWith: FEE_WITHHOLDING_CALENDAR_PREFIX } } },
    { feeWithholdingPayments: { some: { entry: { status: "posted" } } } },
  ],
} satisfies Prisma.CalendarItemWhereInput;

/** The deadlines in use: 源泉 with a payment behind it, and 算定基礎届 while 給与 is on. */
export async function calendarVisible(db: Db): Promise<Prisma.CalendarItemWhereInput> {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { payrollEnabled: true, booksEnabled: true },
  });
  if (!effectiveBooks(company))
    return {
      AND: [
        feeCalendarVisible,
        { fiscalYearId: null },
        {
          OR: [
            { ruleKey: { startsWith: "payroll." } },
            { ruleKey: { startsWith: "labor-insurance." } },
            { ruleKey: { startsWith: "service_contract." } },
          ],
        },
      ],
    };
  return company?.payrollEnabled === false
    ? {
        AND: [
          feeCalendarVisible,
          { OR: [{ ruleKey: null }, { ruleKey: { not: ASSESSMENT_KEY } }] },
        ],
      }
    : feeCalendarVisible;
}
