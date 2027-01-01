import {
  FEE_WITHHOLDING_KINDS,
  PARTNER_HONORIFICS,
  type PartnerHonorific,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { features } from "./features";
import { mergePayerNames } from "./partner-payer-names";
import { SettingsError } from "./errors";
import {
  partnerPaymentTermsSchema,
  billingSettingsSchema,
  type BillingSettingsInput,
} from "./schemas/payables";
import { lockSettings, runInTransaction } from "./transaction";

const optional = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label}は ${max} 文字以内で入力してください`)
    .transform((v) => v || null);
const partnerId = z.string().min(1).max(100);

import { mailCcField } from "./schemas/mail";

export const partnerContactSchema = z.object({
  legalName: optional("正式な名前", 200),
  contactName: optional("担当者", 120),
  address: optional("住所", 500),
  email: z
    .union([z.literal(""), z.email("メールアドレスの形式を確認してください")])
    .transform((v) => v || null),
  recipientHonorific: z
    .union([z.literal(""), z.enum(PARTNER_HONORIFICS)])
    .transform((v): PartnerHonorific | null => v || null),
  invoiceCc: mailCcField,
  isIndividual: z
    .enum(["", "individual", "company"])
    .transform((value) => (value === "" ? null : value === "individual")),
});

export type PartnerContactInput = z.input<typeof partnerContactSchema>;

const bankKana = new Map(
  Array.from({ length: 0xff9f - 0xff61 + 1 }, (_, i) => String.fromCharCode(0xff61 + i)).map(
    (char) => [char.normalize("NFKC"), char],
  ),
);

export function normalizeTransferKana(value: string): string {
  const small = "ァィゥェォッャュョヮ";
  const regular = "アイウエオツヤユヨワ";
  return [...value.trim().normalize("NFKC").toUpperCase().normalize("NFD")]
    .map((char) => {
      const point = char.codePointAt(0) ?? 0;
      if (point >= 0x3041 && point <= 0x3096) char = String.fromCharCode(point + 0x60);
      if (char === "\u3099") return "ﾞ";
      if (char === "\u309a") return "ﾟ";
      if (char === "・") return ".";
      const index = small.indexOf(char);
      return bankKana.get(index < 0 ? char : regular[index]!) ?? char;
    })
    .join("");
}

const transferName = (label: string) =>
  z.string().trim().min(1, `${label}を選んでください`).max(150);

export const partnerBankAccountSchema = z.object({
  bankCode: z.string().regex(/^\d{4}$/, "金融機関を選んでください"),
  bankName: transferName("金融機関"),
  branchCode: z.string().regex(/^\d{3}$/, "支店を選んでください"),
  branchName: transferName("支店"),
  accountType: z.enum(["ordinary", "checking", "savings"]),
  accountNumber: z
    .string()
    .trim()
    .transform((v) => v.normalize("NFKC"))
    .pipe(z.string().regex(/^\d{7}$/, "口座番号を半角数字 7 桁で入力してください")),
  holderKana: z
    .string()
    .max(120)
    .transform(normalizeTransferKana)
    .pipe(
      z
        .string()
        .regex(
          /^[0-9A-Z .()\-ｦ-ﾟ]{1,30}$/,
          "口座名義を全銀形式で使える 30 文字以内のカナで入力してください",
        ),
    ),
});

export type PartnerBankAccount = z.output<typeof partnerBankAccountSchema>;

export const PARTNER_BANK_ACCOUNT_TYPES = {
  ordinary: "普通",
  checking: "当座",
  savings: "貯蓄",
} as const;

export const partnerWithholdingSchema = z
  .union([z.literal(""), z.enum(FEE_WITHHOLDING_KINDS)])
  .transform((kind) => kind || null);

function bankTarget(id: string) {
  return { id, field: "partner_bank_account" as const };
}

function decryptBankAccount(id: string, encrypted: string): PartnerBankAccount {
  try {
    return partnerBankAccountSchema.parse(
      JSON.parse(personalDataCipher().decrypt(encrypted, bankTarget(id))),
    );
  } catch {
    throw new SettingsError("振込先を表示できませんでした");
  }
}

function bankSummary(bank: PartnerBankAccount): string {
  return `${bank.bankName} ${bank.branchName} ${PARTNER_BANK_ACCOUNT_TYPES[bank.accountType]}`;
}

function maskedNumber(bank: PartnerBankAccount) {
  return `••••${bank.accountNumber.slice(-4)}`;
}

/** Only masked account labels leave the directory list query. */
export async function listPartnerBankLabels(db: Db, partnerIds: readonly string[]) {
  const accounts = await db.partnerBankAccount.findMany({
    where: { isActive: true, partnerId: { in: [...partnerIds] } },
    select: { partnerId: true, encrypted: true },
  });
  return accounts.map(({ partnerId, encrypted }) => {
    try {
      const bank = decryptBankAccount(partnerId, encrypted);
      return [
        partnerId,
        `${PARTNER_BANK_ACCOUNT_TYPES[bank.accountType]} ${maskedNumber(bank)}`,
      ] as const;
    } catch (error) {
      if (error instanceof SettingsError) return [partnerId, "登録済み"] as const;
      throw error;
    }
  });
}

/** Hot path for transfers. Callers must authorize and audit the resulting export. */
export async function readPartnerBankAccount(
  db: Db,
  id: string,
): Promise<PartnerBankAccount | null> {
  const partner = await db.partner.findUnique({ where: { id }, select: { mergedIntoId: true } });
  if (!partner) return null;
  const canonical = partner.mergedIntoId ?? id;
  const bank = await db.partnerBankAccount.findUnique({ where: { partnerId: canonical } });
  return bank?.isActive ? decryptBankAccount(canonical, bank.encrypted) : null;
}

export async function revealPartnerBankAccount(
  db: Db,
  rawId: string,
  actor: string,
): Promise<string> {
  const id = partnerId.parse(rawId);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const bank = await tx.partnerBankAccount.findUnique({ where: { partnerId: id } });
    if (!bank?.isActive) throw new SettingsError("振込先が登録されていません");
    const account = decryptBankAccount(id, bank.encrypted);
    await auditPersonalDataAccess(tx, actor, "view", bankTarget(id));
    return `${bankSummary(account)} ${account.accountNumber} ${account.holderKana}`;
  });
}

export async function getPartnerDirectory(db: Db, id: string) {
  const row = await db.partner.findUnique({
    where: { id },
    select: {
      legalName: true,
      contactName: true,
      address: true,
      email: true,
      invoiceCc: true,
      recipientHonorific: true,
      isIndividual: true,
      withholdingKind: true,
      mergedIntoId: true,
      billingClosingDay: true,
      billingDueMonths: true,
      billingDueDay: true,
      invoiceRounding: true,
      paymentClosingDay: true,
      paymentDueMonths: true,
      paymentDueDay: true,
      payerNames: { select: { name: true, matchKey: true }, orderBy: { lastUsedAt: "desc" } },
      aliases: { select: { id: true, name: true }, orderBy: { name: "asc" } },
      bankAccount: { select: { encrypted: true, isActive: true } },
    },
  });
  if (!row) return null;
  const { bankAccount, ...directory } = row;
  const bank =
    !directory.mergedIntoId && bankAccount?.isActive
      ? decryptBankAccount(id, bankAccount.encrypted)
      : null;
  return {
    ...directory,
    recipientHonorific: partnerContactSchema.shape.recipientHonorific.parse(
      row.recipientHonorific ?? "",
    ),
    withholdingKind: partnerWithholdingSchema.parse(row.withholdingKind ?? ""),
    maskedBankAccount: bank ? `${bankSummary(bank)} ${maskedNumber(bank)}` : null,
  };
}

export async function savePartnerContact(
  db: Db,
  rawId: string,
  input: PartnerContactInput,
  actor: string,
) {
  const id = partnerId.parse(rawId);
  const data = partnerContactSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const row = await tx.partner.findUnique({ where: { id } });
    if (!row || row.mergedIntoId)
      throw new SettingsError("変更する取引先を一覧から選び直してください");
    const changed = (Object.keys(data) as (keyof typeof data)[]).filter((key) =>
      key === "invoiceCc"
        ? data.invoiceCc !== undefined && data.invoiceCc.join(",") !== row.invoiceCc.join(",")
        : data[key] !== row[key],
    );
    if (!changed.length) return;
    await tx.partner.update({
      where: { id },
      data: { ...data, ...(data.isIndividual !== true ? { withholdingKind: null } : {}) },
    });
    await appendAuditLog(tx, {
      actor,
      action: "partner.contact_update",
      entity: "partner",
      entityId: id,
      after: { fields: changed },
    });
  });
}

export async function savePartnerPaymentSettings(
  db: Db,
  input: {
    partnerId: string;
    billing?: BillingSettingsInput;
    closingDay: string;
    dueMonths: string;
    dueDay: string;
    withholdingKind: string;
    bankChange: "keep" | "replace" | "deactivate";
    bank?: z.input<typeof partnerBankAccountSchema>;
  },
  actor: string,
) {
  const { partnerId: id, terms } = partnerPaymentTermsSchema.parse(input);
  const billing = input.billing ? billingSettingsSchema.parse(input.billing) : undefined;
  const requestedWithholding = partnerWithholdingSchema.parse(input.withholdingKind);
  const bank = input.bankChange === "replace" ? partnerBankAccountSchema.parse(input.bank) : null;
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const row = await tx.partner.findUnique({ where: { id } });
    if (!row || row.mergedIntoId)
      throw new SettingsError("変更する取引先を一覧から選び直してください");
    const patch = {
      ...billing,
      paymentClosingDay: terms?.closingDay ?? null,
      paymentDueMonths: terms?.dueMonths ?? null,
      paymentDueDay: terms?.dueDay ?? null,
      withholdingKind: row.isIndividual === true ? requestedWithholding : null,
    };
    const changes = Object.keys(patch).filter(
      (key) => patch[key as keyof typeof patch] !== row[key as keyof typeof patch],
    );
    if (changes.length) await tx.partner.update({ where: { id }, data: patch });

    if (input.bankChange !== "keep") {
      const previous = await tx.partnerBankAccount.findUnique({ where: { partnerId: id } });
      if (bank) {
        const value = JSON.stringify(bank);
        if (
          !previous?.isActive ||
          value !== JSON.stringify(decryptBankAccount(id, previous.encrypted))
        ) {
          const encrypted = personalDataCipher().encrypt(value, bankTarget(id));
          await tx.partnerBankAccount.upsert({
            where: { partnerId: id },
            create: { partnerId: id, encrypted },
            update: { encrypted, isActive: true },
          });
          changes.push("bankAccount");
        }
      } else if (previous?.isActive) {
        await tx.partnerBankAccount.update({ where: { partnerId: id }, data: { isActive: false } });
        changes.push("bankAccount");
      }
    }
    if (!changes.length) return;
    await appendAuditLog(tx, {
      actor,
      action: "partner.payment_settings_update",
      entity: "partner",
      entityId: id,
      after: { fields: changes },
    });
  });
}

function normalizedReading(value: string | null): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60))
    .replace(/\s+/g, "");
}

type DuplicatePartner = {
  id: string;
  name: string;
  nameKana: string | null;
  invoiceRegistrationNumber: string | null;
  dismissedDuplicateIds: string[];
};

function duplicate(a: DuplicatePartner, b: DuplicatePartner) {
  const reading = normalizedReading(a.nameKana);
  return (
    ((!!reading && reading === normalizedReading(b.nameKana)) ||
      (!!a.invoiceRegistrationNumber &&
        a.invoiceRegistrationNumber === b.invoiceRegistrationNumber)) &&
    !a.dismissedDuplicateIds.includes(b.id) &&
    !b.dismissedDuplicateIds.includes(a.id)
  );
}

export async function listPartnerDuplicates(db: Db) {
  const rows = await db.partner.findMany({
    where: { isActive: true, mergedIntoId: null },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      nameKana: true,
      invoiceRegistrationNumber: true,
      dismissedDuplicateIds: true,
    },
  });
  return rows.flatMap((first, i) =>
    rows
      .slice(i + 1)
      .filter((second) => duplicate(first, second))
      .map((second) => ({
        first: { id: first.id, name: first.name },
        second: { id: second.id, name: second.name },
      })),
  );
}

export async function partnerMergeCounts(db: Db, id: string) {
  const where = { partnerId: id };
  const [entries, invoices, documents, payerNames] = await Promise.all([
    db.journalEntry.count({ where: { lines: { some: where } } }),
    features.find((feature) => feature.partnerInvoices)?.partnerInvoices?.(db, id) ?? 0,
    db.document.count({ where }),
    db.partnerPayerName.count({ where }),
  ]);
  return { entries, invoices, documents, payerNames };
}

export async function decidePartnerDuplicate(
  db: Db,
  rawSource: string,
  rawTarget: string,
  decision: "merge" | "dismiss",
  actor: string,
) {
  const sourceId = partnerId.parse(rawSource);
  const targetId = partnerId.parse(rawTarget);
  if (sourceId === targetId) throw new SettingsError("別の取引先を選んでください");
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const [source, target] = await Promise.all([
      tx.partner.findUnique({ where: { id: sourceId } }),
      tx.partner.findUnique({ where: { id: targetId } }),
    ]);
    if (!source || !target || !target.isActive || target.mergedIntoId) {
      throw new SettingsError("取引先を一覧から選び直してください");
    }
    if (decision === "merge" && source.mergedIntoId === targetId) return;
    if (decision === "dismiss" && source.dismissedDuplicateIds.includes(targetId)) return;
    if (!source.isActive || source.mergedIntoId || !duplicate(source, target)) {
      throw new SettingsError("統合の候補が変わりました。一覧を読み込み直してください");
    }
    const payerNames = decision === "merge" ? await mergePayerNames(tx, sourceId, targetId) : [];
    if (decision === "merge") {
      await tx.partner.updateMany({
        where: { mergedIntoId: sourceId },
        data: { mergedIntoId: targetId },
      });
      await tx.partner.update({
        where: { id: sourceId },
        data: { mergedIntoId: targetId, isActive: false },
      });
    } else {
      await tx.partner.update({
        where: { id: sourceId },
        data: { dismissedDuplicateIds: { push: targetId } },
      });
    }
    await appendAuditLog(tx, {
      actor,
      action: decision === "merge" ? "partner.merge" : "partner.merge_dismiss",
      entity: "partner",
      entityId: sourceId,
      after: { targetId, payerNames },
    });
  });
}
