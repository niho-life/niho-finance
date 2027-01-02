import {
  assessConsumptionTax,
  type PreBookSales,
  consumptionTaxPeriods,
  type CalendarDate,
  type ConsumptionTaxAssessment,
  type FiscalYearPeriod,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { getCompany, type CompanySettings, type FiscalYearSettings } from "./settings-read";
import { type WriteOptions } from "./settings";
import { idField } from "./schemas/fields";
import { lockSettings, runInTransaction } from "./transaction";

type CompanyRegistration = Pick<
  CompanySettings,
  "invoiceRegistrationNumber" | "invoiceRegisteredOn"
> &
  Partial<Pick<CompanySettings, "preBookTax">>;
type AssessmentYear = Pick<
  FiscalYearSettings,
  "id" | "no" | "startDate" | "endDate" | "invoiceRegistrationApplies"
>;

export async function loadConsumptionTaxAssessments(
  db: Db,
  fiscalYears: readonly FiscalYearSettings[],
  company: CompanyRegistration | null,
  proposal?: FiscalYearPeriod | null,
): Promise<{
  years: Record<string, ConsumptionTaxAssessment>;
  proposed: ConsumptionTaxAssessment | null;
}> {
  const targets: AssessmentYear[] = [...fiscalYears];
  const last = fiscalYears.at(-1);
  const proposed = proposal && last ? { ...proposal, id: "next", no: last.no + 1 } : null;
  if (proposed) targets.push(proposed);
  const settings = company?.preBookTax ?? (await getCompany(db))?.preBookTax;
  const preBook: PreBookSales[] = (settings?.years ?? []).map((year) => ({
    ...year,
    sales: BigInt(year.sales),
    specificSales: BigInt(year.specificSales),
    payroll: year.payroll === null ? null : BigInt(year.payroll),
  }));
  const latestStart = targets
    .filter((year) => year.no <= 2)
    .map((year) => year.startDate)
    .sort()
    .at(-1);
  const capitalLines = latestStart
    ? await db.journalLine.findMany({
        where: {
          account: { code: "3000" },
          // Voided entries and reversals count on their own dates, as in the balance of the book.
          journalEntry: { entryDate: { lte: toDbDate(latestStart) } },
        },
        select: { side: true, amount: true, journalEntry: { select: { entryDate: true } } },
      })
    : [];
  function capitalOn(date: CalendarDate) {
    let balance = 0n;
    for (const line of capitalLines) {
      if (fromDbDate(line.journalEntry.entryDate) <= date)
        balance += line.side === "credit" ? line.amount : -line.amount;
    }
    // Nothing registered, or only an entry that was voided on the same day.
    return balance === 0n ? null : balance;
  }
  const periods = targets.map((year) => ({
    year,
    periods: consumptionTaxPeriods(year, fiscalYears, preBook),
  }));
  const methods = new Map(fiscalYears.map((year) => [year.id, year]));
  const sourceIds = [
    ...new Set(
      periods.flatMap(({ periods }) => [
        ...periods.basis.map((range) => range.yearId),
        ...(periods.specific ? [periods.specific.yearId] : []),
      ]),
    ),
  ].filter((id) => methods.has(id));
  const lines = sourceIds.length
    ? await db.journalLine.findMany({
        where: {
          taxCategory: { direction: "sales", kind: { in: ["taxable", "export"] } },
          journalEntry: {
            fiscalYearId: { in: sourceIds },
            kind: { notIn: ["closing", "opening"] },
          },
        },
        select: {
          amount: true,
          taxAmount: true,
          side: true,
          journalEntry: { select: { fiscalYearId: true, entryDate: true } },
        },
      })
    : [];
  const amounts = new Map<string, Map<CalendarDate, bigint>>();
  for (const line of lines) {
    const id = line.journalEntry.fiscalYearId;
    const fiscalYear = methods.get(id)!;
    const date = fromDbDate(line.journalEntry.entryDate);
    const byDate = amounts.get(id) ?? new Map<CalendarDate, bigint>();
    // Voids and their posted opposite entries participate with opposite signs, including when the correction is in a later period.
    const tax =
      fiscalYear.consumptionTax !== "exempt" && fiscalYear.accountingMethod === "tax_inclusive"
        ? line.taxAmount
        : 0n;
    const signed = (line.amount - tax) * (line.side === "credit" ? 1n : -1n);
    byDate.set(date, (byDate.get(date) ?? 0n) + signed);
    amounts.set(id, byDate);
  }
  const assessments = Object.fromEntries(
    periods.map(({ year, periods }) => {
      const registered =
        year.invoiceRegistrationApplies ??
        Boolean(
          company?.invoiceRegistrationNumber &&
          (!company.invoiceRegisteredOn || company.invoiceRegisteredOn <= year.endDate),
        );
      return [
        year.id,
        assessConsumptionTax(
          periods,
          registered,
          ({ yearId, startDate, endDate }) => {
            let total = 0n;
            for (const [date, value] of amounts.get(yearId) ?? []) {
              if (date >= startDate && date <= endDate) total += value;
            }
            return total;
          },
          year.no <= 2 ? capitalOn(year.startDate) : undefined,
        ),
      ];
    }),
  );
  const { next = null, ...years } = assessments;
  return { years, proposed: next };
}

const setting = z.object({
  id: idField("会計期間"),
  value: z.enum(["registered", "unregistered", "company"]),
});

export async function saveFiscalYearInvoiceRegistration(
  db: Db,
  input: z.input<typeof setting>,
  options: WriteOptions,
) {
  const { id, value } = setting.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "fiscalYears");
    const year = await tx.fiscalYear.findUnique({ where: { id } });
    if (!year) throw new SettingsError("会計期間が見つかりません");
    const invoiceRegistrationApplies = value === "company" ? null : value === "registered";
    if (year.invoiceRegistrationApplies === invoiceRegistrationApplies) return;
    await tx.fiscalYear.update({ where: { id }, data: { invoiceRegistrationApplies } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "fiscal_year.invoice_registration",
      entity: "fiscal_year",
      entityId: id,
      before: { invoiceRegistrationApplies: year.invoiceRegistrationApplies },
      after: { invoiceRegistrationApplies },
    });
  });
}
