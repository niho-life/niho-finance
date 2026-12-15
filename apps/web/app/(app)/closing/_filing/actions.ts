"use server";

import {
  getPrismaClient,
  saveCorporateFilingInputs,
  saveConsumptionFilingInputs,
  saveFilingShareholders,
  saveFilingWorkflow,
  SettingsError,
} from "@niho-finance/db";
import { FILING_ADJUSTMENTS, FILING_TAXES } from "@niho-finance/reports";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

function table(value: string, min: number, max: number, field: string) {
  return value
    .split(/\r?\n/)
    .filter((row) => row.trim())
    .map((row, index) => {
      const columns = row.split(/\t|\|/).map((part) => part.trim());
      if (
        columns.length < min ||
        columns.length > max ||
        columns.slice(0, min).some((part) => !part)
      ) {
        throw new SettingsError(`${index + 1}行目の項目数と区切りを確かめてください`, { field });
      }
      return columns;
    });
}

export async function saveCorporateFilingAction(fiscalYearId: string, formData: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = formValues(formData);
    const amounts = (prefix: string, keys: readonly string[]) =>
      Object.fromEntries(
        keys.flatMap((key) => (values[prefix + key]?.trim() ? [[key, values[prefix + key]]] : [])),
      );
    const optionalAmount = (field: string) => values[field]?.trim() || undefined;
    const losses = (field: string) =>
      values[field + "Known"] === "on"
        ? table(values[field] ?? "", 3, 3, field).map(([startDate, endDate, remaining]) => ({
            startDate,
            endDate,
            remaining,
          }))
        : undefined;
    const interim = FILING_TAXES.map((tax) => tax.key);
    await saveCorporateFilingInputs(
      getPrismaClient(),
      parseId(fiscalYearId),
      {
        adjustments: amounts(
          "adjustment.",
          FILING_ADJUSTMENTS.map((item) => item.key),
        ),
        confirmedAdjustments: values.confirmedAdjustments === "on",
        interestTax: optionalAmount("interestTax"),
        openingReserve: optionalAmount("openingReserve"),
        priorLosses: losses("priorLosses"),
        carriedLosses: losses("carriedLosses"),
        confirmedMeals: values.confirmedMeals === "on",
        meals: table(values.meals ?? "", 2, 3, "meals").map(([entryNo, people, scope]) => {
          if (scope && scope !== "社内")
            throw new SettingsError("社内の飲食は3列目に「社内」と入れてください", {
              field: "meals",
            });
          return { entryNo: Number(entryNo), people: Number(people), internal: scope === "社内" };
        }),
        taxPayments:
          values.taxPaymentsKnown === "on"
            ? table(values.taxPayments ?? "", 6, 6, "taxPayments").map(
                ([code, opening, assessed, reserve, advance, expensed]) => ({
                  code,
                  opening,
                  assessed,
                  reserve,
                  advance,
                  expensed,
                }),
              )
            : undefined,
        interimAssessed: amounts("interim.", interim),
        finalTaxes: amounts("final.", interim),
      },
      { actor: await actor() },
    );
    return null;
  });
  if (result.ok) revalidatePath("/closing");
  return result;
}

export async function saveFilingShareholdersAction(formData: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = formValues(formData);
    await saveFilingShareholders(
      getPrismaClient(),
      table(values.shareholders ?? "", 4, 5, "shareholders").map(
        ([name, group, shares, since, until]) => ({
          name,
          group,
          shares,
          since,
          until: until || undefined,
        }),
      ),
      { actor: await actor() },
    );
    return null;
  });
  if (result.ok) {
    revalidatePath("/settings/company");
    revalidatePath("/closing");
  }
  return result;
}

export async function saveConsumptionFilingAction(fiscalYearId: string, formData: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = formValues(formData);
    const matches = (field: string) =>
      table(values[field] ?? "", 2, 2, field).map(([match, taxClass]) => ({
        match,
        taxClass: Number(taxClass),
      }));
    await saveConsumptionFilingInputs(
      getPrismaClient(),
      parseId(fiscalYearId),
      {
        interimNational: values.interimNational?.trim() || undefined,
        interimLocal: values.interimLocal?.trim() || undefined,
        finalNational: values.finalNational?.trim() || undefined,
        classDefault: values.classDefault ? Number(values.classDefault) : undefined,
        byPartner: matches("byPartner"),
        byItem: matches("byItem"),
        overrides: table(values.overrides ?? "", 3, 3, "overrides").map(
          ([entryNo, lineNo, taxClass]) => ({
            entryNo: Number(entryNo),
            lineNo: Number(lineNo),
            taxClass: Number(taxClass),
          }),
        ),
        proportional: values.proportional === "on",
        ordinaryTransactions: values.ordinaryTransactions === "on",
        voluntaryInterim: values.voluntaryInterim === "on",
      },
      { actor: await actor() },
    );
    return null;
  });
  if (result.ok) revalidatePath("/closing");
  return result;
}

export async function saveFilingWorkflowAction(fiscalYearId: string, input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    await saveFilingWorkflow(getPrismaClient(), parseId(fiscalYearId), input, {
      actor: await actor(),
    });
    return null;
  });
  if (result.ok) revalidatePath("/closing", "layout");
  return result;
}
