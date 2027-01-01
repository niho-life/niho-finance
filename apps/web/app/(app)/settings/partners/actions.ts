"use server";

import {
  addPartnerPayerName,
  removePartnerPayerName,
  decidePartnerDuplicate,
  getPrismaClient,
  importPartnerCsv,
  partnerMergeCounts,
  previewPartnerCsv,
  revealPartnerBankAccount,
  savePartnerContact,
  runInTransaction,
  savePartnerPaymentSettings,
  SettingsError,
  type PartnerContactInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import banks from "zengin-code";
import { z } from "zod";
import { findBanks } from "@/lib/bank-search";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function searchPartnerBankAction(query: string, bankCode?: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => Promise.resolve(findBanks(query, bankCode)));
}

function text(data: FormData, field: string) {
  const value = data.get(field);
  return typeof value === "string" ? value.trim() : "";
}

export async function savePartnerDirectoryAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    let bankChange = z
      .enum(["keep", "replace", "deactivate"])
      .parse(text(form, "bankChange") || "keep");
    const bankCode = text(form, "bankCode");
    const branchCode = text(form, "branchCode");
    const bankName = banks[bankCode]?.name;
    const branchName = banks[bankCode]?.branches?.[branchCode]?.name;
    if (bankChange === "replace") {
      const missing = [
        [bankName, "金融機関"],
        [branchName, "支店"],
        [text(form, "accountNumber"), "口座番号"],
        [text(form, "holderKana"), "口座名義（カナ）"],
      ]
        .filter(([value]) => !value)
        .map(([, name]) => name);
      if (
        missing.length === 4 &&
        !text(form, "bankQuery") &&
        !text(form, "branchQuery") &&
        text(form, "accountType") === "ordinary"
      )
        bankChange = "keep";
      else if (missing.length) throw new SettingsError(`${missing.join("・")}を入力してください`);
    }
    const who = await actor();
    try {
      await runInTransaction(getPrismaClient(), async (tx) => {
        await savePartnerContact(
          tx,
          id,
          {
            legalName: text(form, "legalName"),
            contactName: text(form, "contactName"),
            invoiceCc: text(form, "invoiceCc"),
            address: text(form, "address"),
            email: text(form, "email"),
            recipientHonorific: text(
              form,
              "recipientHonorific",
            ) as PartnerContactInput["recipientHonorific"],
            isIndividual: text(form, "isIndividual") as PartnerContactInput["isIndividual"],
          },
          who,
        );
        await savePartnerPaymentSettings(
          tx,
          {
            partnerId: id,
            billing: {
              billingClosingDay: text(form, "billingClosingDay"),
              billingDueMonths: text(form, "billingDueMonths"),
              billingDueDay: text(form, "billingDueDay"),
              invoiceRounding: text(form, "invoiceRounding"),
            },
            closingDay: text(form, "closingDay"),
            dueMonths: text(form, "dueMonths"),
            dueDay: text(form, "dueDay"),
            withholdingKind: text(form, "withholdingKind"),
            bankChange,
            ...(bankChange === "replace"
              ? {
                  bank: {
                    bankCode,
                    bankName: bankName ?? "",
                    branchCode,
                    branchName: branchName ?? "",
                    accountType: z
                      .enum(["ordinary", "checking", "savings"])
                      .parse(text(form, "accountType")),
                    accountNumber: text(form, "accountNumber"),
                    holderKana: text(form, "holderKana"),
                  },
                }
              : {}),
          },
          who,
        );
      });
    } catch (error) {
      if (error instanceof SettingsError || error instanceof z.ZodError) throw error;
      throw new SettingsError("支払の設定を保存できませんでした");
    }
    return null;
  });
  if (result.ok) revalidatePath("/settings/partners");
  return result;
}

export async function revealPartnerBankAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  try {
    return {
      ok: true,
      value: await revealPartnerBankAccount(getPrismaClient(), id, await actor()),
    } as const;
  } catch {
    return { ok: false } as const;
  }
}

export async function loadPartnerMergeCountsAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => partnerMergeCounts(getPrismaClient(), z.string().min(1).max(64).parse(id)));
}

export async function decidePartnerDuplicateAction(
  source: string,
  target: string,
  decision: "merge" | "dismiss",
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    await decidePartnerDuplicate(
      getPrismaClient(),
      source,
      target,
      z.enum(["merge", "dismiss"]).parse(decision),
      await actor(),
    );
    return null;
  });
  if (result.ok) revalidatePath("/settings/partners");
  return result;
}

export async function previewPartnerCsvAction(source: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() =>
    previewPartnerCsv(getPrismaClient(), z.string().max(1_000_000).parse(source)),
  );
}

export async function importPartnerCsvAction(source: string, token: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () =>
    importPartnerCsv(
      getPrismaClient(),
      z.string().max(1_000_000).parse(source),
      z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .parse(token),
      await actor(),
    ),
  );
  if (result.ok) revalidatePath("/settings/partners");
  return result;
}

export async function savePayerNameAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const who = await actor();
    const key = text(form, "remove");
    if (key) await removePartnerPayerName(getPrismaClient(), id, key, who);
    else await addPartnerPayerName(getPrismaClient(), id, z.string().parse(form.get("name")), who);
    return null;
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
