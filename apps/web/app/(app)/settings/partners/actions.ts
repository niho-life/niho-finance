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
  savePartnerPaymentSettings,
  SettingsError,
  type PartnerContactInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import banks from "zengin-code";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

type NamedCode = { code: string; name: string; kana: string; hira: string; roma: string };

function matchOptions(rows: NamedCode[], query: string) {
  const key = query.trim().normalize("NFKC").toLowerCase().slice(0, 60);
  return rows
    .filter((row) =>
      [row.code, row.name, row.kana, row.hira, row.roma].some((value) =>
        value?.normalize("NFKC").toLowerCase().includes(key),
      ),
    )
    .slice(0, 20)
    .map(({ code, name }) => ({ code, name }));
}

export async function searchPartnerBankAction(query: string, bankCode?: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => {
    const term = z.string().max(100).parse(query);
    const code = z
      .string()
      .regex(/^\d{4}$/)
      .optional()
      .parse(bankCode);
    return Promise.resolve(
      matchOptions(code ? Object.values(banks[code]?.branches ?? {}) : Object.values(banks), term),
    );
  });
}

function text(data: FormData, field: string) {
  const value = data.get(field);
  return typeof value === "string" ? value.trim() : "";
}

export async function savePartnerContactAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    await savePartnerContact(
      getPrismaClient(),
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
      await actor(),
    );
    return null;
  });
  if (result.ok) revalidatePath("/settings/partners");
  return result;
}

export async function savePartnerPaymentAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const bankChange = z
      .enum(["keep", "replace", "deactivate"])
      .parse(text(form, "bankChange") || "keep");
    const bankCode = text(form, "bankCode");
    const branchCode = text(form, "branchCode");
    const bankName = banks[bankCode]?.name;
    const branchName = banks[bankCode]?.branches?.[branchCode]?.name;
    if (bankChange === "replace" && (!bankName || !branchName)) {
      throw new SettingsError("金融機関と支店を検索して選んでください");
    }
    const who = await actor();
    try {
      await savePartnerPaymentSettings(
        getPrismaClient(),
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
