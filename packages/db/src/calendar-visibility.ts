import { FEE_WITHHOLDING_CALENDAR_PREFIX } from "@niho-finance/ledger";
import type { Db } from "./audit";
import type { Prisma } from "./prisma";

export function deadlinePath(books: boolean) {
  return books ? "/closing?tab=deadlines" : "/actions";
}

export const ASSESSMENT_KEY = "annual.withholding-special-jul";

/** What a company files because it pays people: due wherever its books are. */
export const PAYROLL_FILING_KEYS = [
  "founding.salary-office-notice",
  "founding.withholding-special-application",
  "founding.social-insurance-application",
  "founding.prescheduled-salary-notice",
  "annual.legal-records",
  ASSESSMENT_KEY,
];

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
  if (company?.booksEnabled === false)
    return {
      AND: [
        feeCalendarVisible,
        {
          OR: [
            {
              fiscalYearId: null,
              OR: [
                { ruleKey: { startsWith: "payroll." } },
                { ruleKey: { startsWith: "labor-insurance." } },
                { ruleKey: { startsWith: "service_contract." } },
              ],
            },
            ...(company.payrollEnabled ? [{ ruleKey: { in: PAYROLL_FILING_KEYS } }] : []),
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
