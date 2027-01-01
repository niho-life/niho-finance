import { createHash } from "node:crypto";
import { csvText, encodeCsv } from "@niho-finance/reports";
import { parseCsvTable } from "@niho-finance/ledger";
import {
  FEE_WITHHOLDING_LABELS,
  INVOICE_ROUNDING_LABELS,
  normalizeInvoiceRegistrationNumber,
  PARTNER_KIND_LABELS,
  type FeeWithholdingKind,
  type PartnerKind,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import {
  partnerContactSchema,
  partnerWithholdingSchema,
  savePartnerContact,
  savePartnerPaymentSettings,
  type PartnerContactInput,
} from "./partner-directory";
import {
  billingSettingsSchema,
  type BillingSettingsInput,
  partnerPaymentTermsSchema,
} from "./schemas/payables";
import { partnerCreateSchema, type PartnerCreateInput } from "./schemas/settings";
import { createPartner, listPartners, updatePartner } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

const headings = [
  "名前",
  "カナ",
  "区分",
  "登録番号",
  "法人・個人",
  "正式な名前",
  "担当者",
  "敬称",
  "住所",
  "メール",
  "既定の科目コード",
  "既定のセグメントコード",
  "既定の税区分",
  "締め日",
  "何か月後",
  "支払日",
  "源泉徴収の報酬区分",
  "請求締め日",
  "請求何か月後",
  "請求支払日",
  "請求端数処理",
] as const;
type Heading = (typeof headings)[number] | "既定の税区分コード";

const honorifics = { company: "御中", individual: "様", none: "なし" } as const;
const legalTypes = { individual: "個人", company: "法人" } as const;
const kinds = Object.entries(PARTNER_KIND_LABELS);
const withholdingKinds = [
  ...Object.entries(FEE_WITHHOLDING_LABELS),
  ["creative", "デザイン・原稿・講演など"],
  ["professional", "士業（弁護士・税理士・社会保険労務士など）"],
  ["judicial_scrivener", "司法書士・土地家屋調査士など"],
];
const formula = /^[\s\uFEFF]*[=+@-]/;
const maxCsvCharacters = 1_000_000;
const maxCsvRows = 1_000;

export async function exportPartnerCsv(db: Db, query?: string, includeInactive = false) {
  const visible = await listPartners(db, { query });
  const rows = await db.partner.findMany({
    where: {
      id: { in: visible.filter((row) => includeInactive || row.isActive).map((row) => row.id) },
    },
    orderBy: [{ nameKana: { sort: "asc", nulls: "last" } }, { name: "asc" }],
    include: {
      defaultAccount: { select: { code: true } },
      defaultSegment: { select: { code: true } },
      defaultTaxCategory: { select: { name: true } },
    },
  });
  return encodeCsv(
    csvText([
      headings,
      ...rows.map((row) =>
        [
          row.name,
          row.nameKana,
          PARTNER_KIND_LABELS[row.kind],
          row.invoiceRegistrationNumber,
          row.isIndividual === null ? null : row.isIndividual ? "個人" : "法人",
          row.legalName,
          row.contactName,
          honorifics[row.recipientHonorific as keyof typeof honorifics],
          row.address,
          row.email,
          row.defaultAccount?.code,
          row.defaultSegment?.code,
          row.defaultTaxCategory?.name,
          row.paymentClosingDay,
          row.paymentDueMonths,
          row.paymentDueDay,
          FEE_WITHHOLDING_LABELS[row.withholdingKind as FeeWithholdingKind],
          row.billingClosingDay,
          row.billingDueMonths,
          row.billingDueDay,
          row.invoiceRounding ? INVOICE_ROUNDING_LABELS[row.invoiceRounding] : null,
        ].map((value) => (typeof value === "string" && formula.test(value) ? `'${value}` : value)),
      ),
    ]),
    "utf8",
  );
}

type CsvRow = {
  id: string | null;
  version: Date | null;
  master: PartnerCreateInput;
  contact: PartnerContactInput;
  payment: {
    billing: BillingSettingsInput;
    closingDay: string;
    dueMonths: string;
    dueDay: string;
    withholdingKind: string;
  };
};

function cleanField(value: string): string {
  const text = value.trim();
  return text.startsWith("'") && formula.test(text.slice(1)) ? text.slice(1) : text;
}

function keyOf(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

async function planCsv(db: Db, text: string) {
  if (!text || text.length > maxCsvCharacters)
    throw new SettingsError("CSV は 1 MB 程度までに分けてください");
  const [header, ...records] = parseCsvTable(text);
  if (
    !header?.includes("名前") ||
    !header.includes("区分") ||
    new Set(header).size !== header.length ||
    header.some(
      (value) => value !== "既定の税区分コード" && !headings.some((heading) => heading === value),
    ) ||
    (header.includes("既定の税区分") && header.includes("既定の税区分コード"))
  ) {
    throw new SettingsError(
      "「名前」と「区分」を含む取引先 CSV を選んでください。書き出した CSV をひな形にできます",
    );
  }
  if (records.length > maxCsvRows) throw new SettingsError("一度に取り込めるのは 1,000 件までです");

  const [partners, accounts, segments, taxes] = await Promise.all([
    db.partner.findMany({ where: { mergedIntoId: null } }),
    db.account.findMany({ select: { id: true, code: true } }),
    db.segment.findMany({ select: { id: true, code: true } }),
    db.taxCategory.findMany({ select: { code: true, name: true } }),
  ]);
  const columns = new Map(header.map((value, index) => [value, index]));
  const seen = new Set<string>();
  const rows: CsvRow[] = [];
  const errors: { line: number; reason: string }[] = [];
  const pick = (
    code: string | undefined,
    existing: string | null | undefined,
    options: { code: string; id: string }[],
    label: string,
  ) => {
    if (code === undefined) return existing ?? null;
    if (code === "") return null;
    const match = options.find((row) => row.code === code);
    if (!match) throw new SettingsError(`${label}が見つかりません`);
    return match.id;
  };
  records.forEach((cells, index) => {
    if (cells.every((cell) => !cell.trim())) return;
    const field = (heading: Heading) => {
      const column = columns.get(heading);
      return column === undefined ? undefined : cleanField(cells[column] ?? "");
    };
    try {
      if (cells.length !== header.length) throw new SettingsError("列の数が見出しと一致しません");
      const name = field("名前") ?? "";
      const kind = (kinds.find(([, label]) => label === field("区分"))?.[0] ??
        field("区分")) as PartnerKind;
      const number = field("登録番号");
      const normalizedNumber = number ? normalizeInvoiceRegistrationNumber(number) : null;
      const numberMatches = normalizedNumber
        ? partners.filter((row) => row.invoiceRegistrationNumber === normalizedNumber)
        : [];
      const nameMatches = partners.filter((row) => keyOf(row.name) === keyOf(name));
      const matches = numberMatches.length ? numberMatches : nameMatches;
      if (
        matches.length > 1 ||
        (numberMatches.length && nameMatches.some((row) => row.id !== numberMatches[0]?.id))
      ) {
        throw new SettingsError("複数の取引先に一致します。一覧で取引先を確認してください");
      }
      const old = matches[0];
      const master = {
        name,
        kind,
        nameKana: field("カナ") ?? old?.nameKana ?? "",
        invoiceRegistrationNumber: number ?? old?.invoiceRegistrationNumber ?? "",
        defaultAccountId: pick(
          field("既定の科目コード"),
          old?.defaultAccountId,
          accounts,
          "既定の科目",
        ),
        defaultSegmentId: pick(
          field("既定のセグメントコード"),
          old?.defaultSegmentId,
          segments,
          "既定のセグメント",
        ),
        defaultTaxCategoryCode: pick(
          field("既定の税区分") ?? field("既定の税区分コード"),
          old?.defaultTaxCategoryCode,
          taxes.flatMap(({ code, name }) => [
            { code, id: code },
            { code: name, id: code },
          ]),
          "既定の税区分",
        ),
      } satisfies PartnerCreateInput;
      partnerCreateSchema.parse(master);
      const legalType = field("法人・個人");
      const honorific = field("敬称");
      const contact: PartnerContactInput = {
        legalName: field("正式な名前") ?? old?.legalName ?? "",
        contactName: field("担当者") ?? old?.contactName ?? "",
        address: field("住所") ?? old?.address ?? "",
        email: field("メール") ?? old?.email ?? "",
        recipientHonorific: (honorific === undefined
          ? (old?.recipientHonorific ?? "")
          : (Object.entries(honorifics).find(([, value]) => value === honorific)?.[0] ??
            honorific)) as PartnerContactInput["recipientHonorific"],
        isIndividual: (legalType === undefined
          ? old?.isIndividual === null || old?.isIndividual === undefined
            ? ""
            : old.isIndividual
              ? "individual"
              : "company"
          : (Object.entries(legalTypes).find(([, value]) => value === legalType)?.[0] ??
            legalType)) as PartnerContactInput["isIndividual"],
      };
      const personal = partnerContactSchema.parse(contact).isIndividual;
      const withholding = field("源泉徴収の報酬区分");
      const rounding = field("請求端数処理");
      const billing = {
        billingClosingDay: field("請求締め日") ?? old?.billingClosingDay?.toString() ?? "",
        billingDueMonths: field("請求何か月後") ?? old?.billingDueMonths?.toString() ?? "",
        billingDueDay: field("請求支払日") ?? old?.billingDueDay?.toString() ?? "",
        invoiceRounding:
          rounding === undefined
            ? (old?.invoiceRounding ?? "")
            : (Object.entries(INVOICE_ROUNDING_LABELS).find(
                ([, label]) => label === rounding,
              )?.[0] ?? rounding),
      };
      billingSettingsSchema.parse(billing);
      const payment = {
        billing,
        closingDay: field("締め日") ?? old?.paymentClosingDay?.toString() ?? "",
        dueMonths: field("何か月後") ?? old?.paymentDueMonths?.toString() ?? "",
        dueDay: field("支払日") ?? old?.paymentDueDay?.toString() ?? "",
        withholdingKind:
          withholding === undefined
            ? personal
              ? (old?.withholdingKind ?? "")
              : ""
            : (withholdingKinds.find(([, label]) => label === withholding)?.[0] ?? withholding),
      };
      partnerPaymentTermsSchema.parse({ partnerId: old?.id ?? "preview", ...payment });
      if (partnerWithholdingSchema.parse(payment.withholdingKind) && personal !== true) {
        throw new SettingsError("源泉徴収の既定は個人の取引先に設定してください");
      }
      const keys = [old ? `id:${old.id}` : `name:${keyOf(name)}`];
      if (normalizedNumber) keys.push(`number:${normalizedNumber}`);
      if (keys.some((key) => seen.has(key)))
        throw new SettingsError("同じ取引先が前の行にあります");
      for (const key of keys) seen.add(key);
      rows.push({ id: old?.id ?? null, version: old?.updatedAt ?? null, master, contact, payment });
    } catch (error) {
      const validation = (error as { issues?: { message: string }[] }).issues?.[0]?.message;
      errors.push({
        line: index + 2,
        reason:
          error instanceof SettingsError
            ? error.message
            : (validation ?? "入力値を確認してください"),
      });
    }
  });
  const updates = rows.filter((row) => row.id).length;
  const summary = {
    creates: rows.length - updates,
    updates,
    errors,
    token: createHash("sha256").update(JSON.stringify({ text, rows, errors })).digest("hex"),
  };
  return { rows, summary };
}

export async function previewPartnerCsv(db: Db, text: string) {
  return (await planCsv(db, text)).summary;
}

export async function importPartnerCsv(db: Db, text: string, token: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const { rows, summary } = await planCsv(tx, text);
    if (summary.token !== token) {
      throw new SettingsError("取込内容が変わりました。もう一度件数を確かめてください");
    }
    for (const row of rows) {
      const { id } = row.id
        ? await updatePartner(tx, { ...row.master, id: row.id }, { actor })
        : await createPartner(tx, row.master, { actor });
      await savePartnerContact(tx, id, row.contact, actor);
      await savePartnerPaymentSettings(
        tx,
        { partnerId: id, ...row.payment, bankChange: "keep" },
        actor,
      );
    }
    if (rows.length)
      await appendAuditLog(tx, {
        actor,
        entity: "partner",
        action: "partner.csv_import",
        entityId: "partner_directory",
        after: {
          created: summary.creates,
          updated: summary.updates,
          skipped: summary.errors.length,
        },
      });
    return { imported: rows.length };
  });
}
