import { safe } from "./csv-safe";
export { safe } from "./csv-safe";
import { csvText, encodeCsv } from "@niho-finance/reports";
import { createHash } from "node:crypto";
import { decodeCsvBytes, parseCsvTable } from "@niho-finance/ledger";
import {
  computeInvoiceTotals,
  INVOICE_ROUNDING_LABELS,
  INVOICE_DOC_TYPE_LABELS,
  isSalesTaxCategoryCode,
  isSupplierDocument,
  LedgerValidationError,
  SALES_TAX_CATEGORY_CHOICES,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, fromDbDate, fromDbDateOrNull } from "./dates";
import { listDocumentPresets } from "./document-presets";
import { loadTaxRules } from "./entries";
import { SettingsError } from "./errors";
import {
  insertInvoiceDraft,
  loadBillingSettings,
  readLines,
  readRecipientSnapshot,
  storedRates,
} from "./invoices";
import type { ActorOptions } from "./journal";
import { invoiceDraftSchema, type ParsedInvoiceDraft } from "./schemas/invoicing";
import {
  listPaymentNoticeSources,
  noticeValues,
  type PaymentNoticeSource,
} from "./supplier-documents";
import { runInTransaction } from "./transaction";

export const DOCUMENT_CSV_COLUMNS = [
  "まとめる番号",
  "取引先",
  "担当者",
  "件名",
  "発行日",
  "期限",
  "品名",
  "数量",
  "単位",
  "単価",
  "税区分",
  "備考",
  "売上の計上日",
] as const;
export const DOCUMENT_CSV_MAX_BYTES = 512 * 1024;

const MAX_ROWS = 500;
const MAX_DOCUMENTS = 100;

/** As the documents name them, NFKC; the rates of food also without 軽減 and as 税区分 has them. */
export const TAX_CODE: Record<string, string> = {
  ...Object.fromEntries(
    SALES_TAX_CATEGORY_CHOICES.map(({ code, label }) => [label.normalize("NFKC"), code]),
  ),
  "8%": "sales_8r",
  "1%": "sales_1r",
  "1%(飲食料品)": "sales_1r",
};

type Column = (typeof DOCUMENT_CSV_COLUMNS)[number];
type CsvRow = Record<Column, string> & { row: number };
type CsvProblem = { row: number; message: string; missingPartner?: boolean };

export const documentCsvExample = [
  DOCUMENT_CSV_COLUMNS.join(","),
  "1,架空デザイン合同会社,架空担当,架空の制作,2026-12-16,2027-01-31,制作一式,1,式,50000,10%,,",
  "1,,,,,,修正作業,2,回,5000,10%,,",
  "",
].join("\r\n");

export function readDocumentCsvTable(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > DOCUMENT_CSV_MAX_BYTES) {
    throw new SettingsError("512 KB 以下の CSV を選んでください");
  }
  const { text, encoding } = decodeCsvBytes(bytes);
  if (text.includes("\uFFFD") || text.includes("\u0000"))
    throw new SettingsError("UTF-8 または Shift_JIS の CSV を選んでください");
  let table: string[][];
  try {
    table = parseCsvTable(text, ",", { rejectUnclosedQuote: true });
  } catch {
    throw new SettingsError("CSV の引用符が閉じていません");
  }
  return { table, encoding };
}

export function parseDocumentCsv(bytes: Uint8Array) {
  const { table, encoding } = readDocumentCsvTable(bytes);
  const [first, ...body] = table;
  const columns = first?.map((value) => value.trim()) ?? [];
  if (
    new Set(columns).size !== columns.length ||
    columns.some((column) => !DOCUMENT_CSV_COLUMNS.some((expected) => expected === column)) ||
    DOCUMENT_CSV_COLUMNS.some((column) => column !== "売上の計上日" && !columns.includes(column))
  ) {
    throw new SettingsError("雛形の列名を揃えてください");
  }
  const rows: CsvRow[] = [];
  const errors: CsvProblem[] = [];
  for (const [index, cells] of body.entries()) {
    if (cells.every((cell) => !cell.trim())) continue;
    const row = index + 2;
    if (cells.length !== columns.length) {
      errors.push({ row, message: "雛形と同じ列数にしてください" });
      continue;
    }
    const values = Object.fromEntries(
      columns.map((column, col) => [column, cells[col]?.trim() ?? ""]),
    ) as Record<Column, string>;
    rows.push({ ...values, row });
  }
  if (rows.length + errors.length > MAX_ROWS)
    throw new SettingsError("一度に取り込めるのは 500 行までです");
  if (!rows.length && !errors.length) throw new SettingsError("明細を 1 行以上入れてください");
  return { rows, errors, encoding, lineCount: rows.length + errors.length };
}

export function previewToken(bytes: Uint8Array, metadata: unknown) {
  return createHash("sha256").update(bytes).update(JSON.stringify(metadata)).digest("hex");
}

async function planDocumentCsv(db: Db, docType: InvoiceDocType, bytes: Uint8Array) {
  const { rows, errors, encoding, lineCount } = parseDocumentCsv(bytes);
  const groups = new Map<string, CsvRow[]>();
  for (const row of rows) {
    const group = row.まとめる番号;
    if (!group) {
      errors.push({ row: row.row, message: "まとめる番号を入力してください" });
      continue;
    }
    const related = groups.get(group) ?? [];
    related.push(row);
    groups.set(group, related);
  }
  if (groups.size > MAX_DOCUMENTS) throw new SettingsError("一度に作れる下書きは 100 通までです");
  const names = [...new Set(rows.map((row) => row.取引先).filter(Boolean))];
  const today = todayInJapan();
  const [partners, rules, presets, payables, billing] = await Promise.all([
    db.partner.findMany({
      where: {
        name: { in: names },
        isActive: true,
        mergedIntoId: null,
        ...(isSupplierDocument(docType)
          ? { kind: { in: ["vendor", "both"] } }
          : { kind: { not: "vendor" } }),
      },
      select: { id: true, name: true, invoiceRounding: true },
    }),
    loadTaxRules(db),
    listDocumentPresets(db),
    docType === "payment_notice" ? listPaymentNoticeSources(db, today) : [],
    loadBillingSettings(db),
  ]);
  const drafts: { input: ParsedInvoiceDraft; source?: PaymentNoticeSource; total: bigint }[] = [];
  const summary: { group: string; partner: string; lines: number; total: string | null }[] = [];

  for (const [group, lines] of groups) {
    const first = lines[0]!;
    const item = { group, partner: "", lines: lines.length, total: null as string | null };
    summary.push(item);
    function header(column: Column) {
      const defined = lines.filter((line) => line[column]);
      const initial = defined[0]?.[column] ?? "";
      for (const line of defined) {
        if (line[column] !== initial)
          errors.push({ row: line.row, message: `${column}は同じ書類の中で揃えてください` });
      }
      return initial;
    }

    const name = header("取引先");
    item.partner = name;
    const matches = partners.filter((partner) => partner.name === name);
    if (matches.length !== 1) {
      errors.push({
        row: lines.find((line) => line.取引先 === name)?.row ?? first.row,
        message: !name
          ? "取引先を入力してください"
          : matches.length
            ? `取引先「${name}」を一件に特定できません`
            : `取引先「${name}」が台帳にありません`,
        missingPartner: Boolean(name) && matches.length === 0,
      });
    }
    const partner = matches[0];
    const linesInput = lines.map((line) => {
      const tax = line.税区分.normalize("NFKC");
      return {
        kind: "amount",
        name: line.品名,
        quantity: line.数量,
        unit: line.単位,
        unitPrice: line.単価,
        taxCategoryCode: isSalesTaxCategoryCode(tax) ? tax : TAX_CODE[tax],
      };
    });
    const parsed = invoiceDraftSchema.safeParse({
      docType,
      partnerId: partner?.id ?? "missing",
      recipientContactName: header("担当者") || undefined,
      title: header("件名"),
      issueDate: header("発行日"),
      revenueDate: header("売上の計上日"),
      dueDate: header("期限"),
      pricesIncludeTax: docType === "payment_notice",
      note: header("備考") || presets[docType]?.note || "",
      lines: linesInput,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const line = issue.path[0] === "lines" ? lines[Number(issue.path[1])] : first;
        errors.push({ row: line?.row ?? first.row, message: issue.message });
      }
      continue;
    }
    const input = parsed.data;
    let total: bigint;
    try {
      total = computeInvoiceTotals(
        input.lines.filter((line) => line.kind === "amount"),
        {
          issueDate: input.issueDate,
          revenueDate: input.revenueDate,
          rounding: partner?.invoiceRounding ?? billing.invoiceRounding,
          pricesIncludeTax: input.pricesIncludeTax,
          taxRules: rules,
        },
      ).total;
    } catch (error) {
      if (!(error instanceof LedgerValidationError)) throw error;
      errors.push({ row: first.row, message: error.message });
      continue;
    }
    item.total = total.toString();
    if (!partner || matches.length !== 1) continue;
    if (docType === "payment_notice") {
      const sources = payables.filter(
        (row) =>
          row.partnerId === partner.id &&
          row.title === input.title &&
          row.due === input.dueDate &&
          row.amount === total,
      );
      if (sources.length !== 1) {
        errors.push({
          row: first.row,
          message: "取引先・件名・期限・金額が合う支払予定を一件に特定できません",
        });
        continue;
      }
      const { kind, id } = sources[0]!;
      drafts.push({ input, total, source: { kind, id } });
    } else {
      drafts.push({ input, total });
    }
  }
  const preview = {
    encoding,
    groups: summary,
    errors: errors.sort((a, b) => a.row - b.row),
    lineCount,
  };
  const token = previewToken(bytes, {
    docType,
    preview,
    drafts: drafts.map(({ input, source }) => ({ id: input.partnerId, source, note: input.note })),
  });
  return { preview: { ...preview, token }, drafts, today };
}

export async function previewDocumentCsv(db: Db, docType: InvoiceDocType, bytes: Uint8Array) {
  return (await planDocumentCsv(db, docType, bytes)).preview;
}

export async function importDocumentCsv(
  db: Db,
  docType: InvoiceDocType,
  bytes: Uint8Array,
  meta: { filename: string; token: string; operationId: string },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"document-csv:" + meta.operationId}, 0))::text`;
    const previous = await tx.auditLog.findFirst({
      where: {
        actor: options.actor,
        entity: "document_csv",
        entityId: meta.operationId,
        action: "document.csv.import",
      },
      select: { after: true },
    });
    if (previous) return z.object({ count: z.number().int() }).parse(previous.after);
    const { drafts, preview, today } = await planDocumentCsv(tx, docType, bytes);
    if (
      preview.errors.length ||
      preview.token !== meta.token ||
      drafts.length !== preview.groups.length
    ) {
      throw new SettingsError("確認内容が変わりました。CSV の取込内容を確かめ直してください");
    }
    for (const { input, source, total } of drafts) {
      const payable = source ? await noticeValues(tx, source, today) : null;
      if (
        payable &&
        (payable.gross !== total ||
          payable.partnerId !== input.partnerId ||
          payable.title !== input.title ||
          payable.due !== input.dueDate)
      )
        throw new SettingsError("支払予定が変わりました。CSV の取込内容を確かめ直してください");
      await insertInvoiceDraft(
        tx,
        input,
        { ...options, fillMissingDueDate: true },
        null,
        source && payable
          ? { kind: "notice", source, withheld: String(payable.withheld) }
          : undefined,
      );
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "document_csv",
      entityId: meta.operationId,
      action: "document.csv.import",
      after: {
        filename: meta.filename,
        docType,
        count: drafts.length,
        lineCount: preview.lineCount,
      },
    });
    return { count: drafts.length };
  });
}

export async function exportInvoiceCsv(db: Db, scope: { fiscalYearId: string }) {
  const documents = await db.invoice.findMany({
    where: {
      docType: "invoice",
      advance: false,
      journalEntry: { fiscalYearId: scope.fiscalYearId },
    },
    include: {
      partner: { select: { name: true } },
      journalEntry: { select: { entryDate: true, no: true } },
    },
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { id: "asc" }],
  });
  const records = documents.flatMap((row) => {
    const recipient = readRecipientSnapshot(row.recipientSnapshot);
    const rates = storedRates(row);
    const revenueDate =
      row.docType === "invoice"
        ? fromDbDate(row.journalEntry?.entryDate ?? row.revenueDate ?? row.issueDate)
        : null;
    return readLines(row.lines).map((line) => [
      INVOICE_DOC_TYPE_LABELS[row.docType],
      row.issuedAt ? row.number : "下書き",
      safe(recipient?.name ?? row.partner.name),
      safe(row.title),
      fromDbDate(row.issueDate),
      revenueDate,
      fromDbDateOrNull(row.dueDate),
      row.journalEntry?.no,
      INVOICE_ROUNDING_LABELS[row.invoiceRounding],
      row.pricesIncludeTax ? "税込" : "税抜",
      line.date,
      safe(line.name),
      ...(line.kind === "text"
        ? [null, null, null, null, null]
        : [
            line.quantity,
            safe(line.unit),
            line.unitPrice,
            rates.find((rate) => rate.taxCategoryCode === line.taxCategoryCode)?.label,
            line.amount,
          ]),
    ]);
  });
  const header = [
    "種別",
    "番号",
    "取引先",
    "件名",
    "発行日",
    "売上の計上日",
    "期限",
    "仕訳番号",
    "端数処理",
    "単価の税",
    "取引年月日",
    "品名",
    "数量",
    "単位",
    "単価",
    "税区分",
    "金額",
  ];
  return { rows: records.length, content: encodeCsv(csvText([header, ...records]), "utf8") };
}
