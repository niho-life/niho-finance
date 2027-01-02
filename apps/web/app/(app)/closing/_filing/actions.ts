"use server";

import { requireBooks } from "@/lib/books-guard";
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

import { filingRows } from "./row-inputs";

export async function saveCorporateFilingAction(fiscalYearId: string, formData: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () => {
    const values = formValues(formData);
    const amounts = (prefix: string, keys: readonly string[]) =>
      Object.fromEntries(
        keys.flatMap((key) => (values[prefix + key]?.trim() ? [[key, values[prefix + key]]] : [])),
      );
    const optionalAmount = (field: string) => values[field]?.trim() || undefined;
    const losses = (field: string) =>
      values[field + "Known"] === "on"
        ? filingRows(values, field, ["開始日", "終了日", "残額"]).map(
            ([startDate, endDate, remaining]) => ({
              startDate,
              endDate,
              remaining,
            }),
          )
        : undefined;
    const taxes = FILING_TAXES.map((tax) => tax.key);
    const editInterim = values.editInterim === "1";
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
        meals: filingRows(values, "meals", ["仕訳", "人数", "飲食の区分"]).map(
          ([entryNo, people, scope]) => {
            if (scope !== "internal" && scope !== "external") {
              throw new SettingsError("飲食の区分を選んでください", { field: "meals" });
            }
            return {
              entryNo: Number(entryNo),
              people: Number(people),
              internal: scope === "internal",
            };
          },
        ),
        taxPayments:
          values.taxPaymentsKnown === "on"
            ? filingRows(values, "taxPayments", [
                "税目",
                "期首未納",
                "当期発生",
                "充当金取崩し",
                "仮払い",
                "損金経理",
              ]).map(([code, opening, assessed, reserve, advance, expensed]) => ({
                code,
                opening,
                assessed,
                reserve,
                advance,
                expensed,
              }))
            : undefined,
        ...(editInterim ? { interimAssessed: amounts("interim.", taxes) } : {}),
        finalTaxes: amounts("final.", taxes),
      },
      { actor: await actor(), preserveInterimAssessed: !editInterim },
    );
    return null;
  });
  if (result.ok) revalidatePath("/closing");
  return result;
}

export async function saveFilingShareholdersAction(formData: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () => {
    const values = formValues(formData);
    await saveFilingShareholders(
      getPrismaClient(),
      filingRows(
        values,
        "shareholders",
        ["株主名", "同族グループ名", "株式数", "保有開始日"],
        ["保有終了日"],
      ).map(([name, group, shares, since, until]) => ({
        name,
        group,
        shares,
        since,
        until: until || undefined,
      })),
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
  await requireBooks();
  const result = await attempt(async () => {
    const values = formValues(formData);
    const matches = (field: string) =>
      filingRows(values, field, [field === "byPartner" ? "取引先名" : "品目名", "事業区分"]).map(
        ([match, taxClass]) => ({
          match,
          taxClass: Number(taxClass),
        }),
      );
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
        overrides: filingRows(values, "overrides", ["仕訳行", "事業区分"]).map(
          ([reference, taxClass]) => {
            const [entryNo, lineNo] = (reference ?? "").split("/");
            return { entryNo: Number(entryNo), lineNo: Number(lineNo), taxClass: Number(taxClass) };
          },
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
  await requireBooks();
  const result = await attempt(async () => {
    await saveFilingWorkflow(getPrismaClient(), parseId(fiscalYearId), input, {
      actor: await actor(),
    });
    return null;
  });
  if (result.ok) revalidatePath("/closing", "layout");
  return result;
}
