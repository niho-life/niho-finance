import {
  buildFreeeJournalExport,
  buildYayoiJournalExport,
  csvText,
  encodeCsv,
  zipFiles,
  CSV_CONTENT_TYPES,
  type ReportSource,
} from "@niho-finance/reports";
import { features } from "./features";
import { effectiveBooks } from "./company-features";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { loadReportSource } from "./reports-query";
import { lockSettings, runInTransaction } from "./transaction";
import { fromDbDate } from "./dates";
import { payrollRedactions, payrollEntrySelect, type PayrollVisibility } from "./payroll-privacy";

type Format = "freee" | "yayoi";
const unsupportedTax = "税区分が未対応";
const payrollRequired = "書き出しには給与の閲覧権限が要ります";
type Writer = PayrollVisibility & { actor: string };
export const pendingJournalExport = { exports: { none: { cancelledAt: null } } };
const historyFields = {
  id: true,
  no: true,
  createdAt: true,
  actor: true,
  count: true,
  format: true,
  cancelledAt: true,
};

async function companyForExport(db: Db, visibility: PayrollVisibility, writing = true) {
  const company = await db.company.findFirstOrThrow({ select: { id: true, booksEnabled: true } });
  if (effectiveBooks(company)) throw new SettingsError("帳簿の設定を確認してください");
  const canExport =
    visibility.payrollDetail ||
    !(await db.journalEntry.findFirst({
      where: { sourceKind: "payroll" },
      select: { id: true },
    }));
  if (writing && !canExport) throw new SettingsError(payrollRequired);
  return { id: company.id, canExport };
}

export function exportRows(
  source: ReportSource,
  ids: ReadonlySet<string>,
  format: Format,
  names: ReadonlyMap<string, string | null>,
) {
  const renamed = {
    ...source,
    accounts: source.accounts.map((account) => ({
      ...account,
      name: names.get(account.id) || account.name,
    })),
  };
  const range = { from: "0001-01-01", to: "9999-12-31" } as const;
  return format === "freee"
    ? buildFreeeJournalExport(renamed, range, ids)
    : buildYayoiJournalExport(renamed, range, ids);
}

async function usedAccounts(db: Db) {
  return db.account.findMany({
    where: { journalLines: { some: {} } },
    select: { id: true, name: true, exportName: true },
    orderBy: { code: "asc" },
  });
}

export async function loadJournalExports(db: Db, visibility: PayrollVisibility, requestedPage = 1) {
  const company = await companyForExport(db, visibility, false);
  const total = await db.journalEntry.count({ where: pendingJournalExport });
  const pageCount = Math.max(1, Math.ceil(total / 50));
  const page = Math.max(1, Math.min(requestedPage, pageCount));
  const origin = {
    sourceId: true,
    invoices: { select: { id: true } },
    saleReceipts: { select: { id: true } },
    payables: { select: { id: true } },
    documentLinks: {
      select: { documentId: true, document: { select: { payableEntryId: true } } },
    },
    expenseClaims: { select: { reportId: true } },
    expensePayments: { select: { claims: { select: { reportId: true } } } },
  } as const;
  const records = await db.journalEntry.findMany({
    where: pendingJournalExport,
    orderBy: [{ entryDate: "asc" }, { no: "asc" }, { id: "asc" }],
    skip: (page - 1) * 50,
    take: 50,
    select: {
      ...payrollEntrySelect,
      ...origin,
      entryDate: true,
      description: true,
      reversalOf: { select: { ...origin, no: true } },
      lines: { where: { side: "debit" }, select: { amount: true } },
    },
  });
  const labels = await payrollRedactions(db, records, visibility);
  const runs = visibility.payrollDetail
    ? await db.payrollRun.findMany({ select: { id: true } })
    : [];
  const bonuses = visibility.payrollDetail
    ? await db.payrollBonusRun.findMany({ select: { id: true } })
    : [];
  const payrollHrefs = new Map([
    ...runs.map((row) => [row.id, `/payroll/runs/${row.id}`] as const),
    ...bonuses.map((row) => [row.id, `/payroll/bonus/${row.id}`] as const),
  ]);
  const ids = new Set(records.map((record) => record.id));
  const excluded = new Map<Format, Set<string>>();
  if (records.length) {
    const source = await loadReportSource(db, {
      ...visibility,
      entryIds: records.flatMap((row) =>
        row.reversalOfId ? [row.id, row.reversalOfId] : [row.id],
      ),
    });
    for (const format of ["freee", "yayoi"] as const) {
      excluded.set(format, new Set(exportRows(source, ids, format, new Map()).excludedIds));
    }
  }
  const installed = new Set(features.flatMap((feature) => feature.keys ?? []));
  const entries = records.map((entry) => {
    const original = entry.reversalOf ?? entry;
    const invoice =
      original.invoices[0]?.id ?? (entry.sourceKind === "invoice" ? original.sourceId : null);
    const receipt = original.saleReceipts[0]?.id;
    const payable =
      original.payables[0]?.id ??
      original.documentLinks.find((link) => link.document.payableEntryId)?.documentId;
    const evidence = original.documentLinks[0]?.documentId;
    const claim =
      original.expenseClaims[0]?.reportId ?? original.expensePayments[0]?.claims[0]?.reportId;
    const payroll = entry.sourceKind === "payroll";
    const href = payroll
      ? visibility.payrollDetail
        ? (payrollHrefs.get(original.sourceId ?? "") ?? "/payroll")
        : null
      : receipt
        ? `/sales/receipts/${receipt}`
        : invoice
          ? `/invoices/${invoice}`
          : payable
            ? `/payables/${payable}`
            : claim
              ? `/me/expenses/${claim}`
              : entry.sourceKind === "expense"
                ? "/expenses"
                : evidence
                  ? `/documents/${evidence}`
                  : "/documents";
    return {
      id: entry.id,
      date: fromDbDate(entry.entryDate),
      reasons: {
        freee: excluded.get("freee")?.has(entry.id) ? unsupportedTax : null,
        yayoi: excluded.get("yayoi")?.has(entry.id) ? unsupportedTax : null,
      },
      description: labels.get(entry.id) ?? entry.description,
      href:
        !href ||
        features.some((feature) => feature.statements) ||
        (href.startsWith("/payroll") && installed.has("payroll")) ||
        (href.startsWith("/sales/") && installed.has("invoicing")) ||
        (href.startsWith("/invoices/") && installed.has("invoicing")) ||
        (href.startsWith("/payables/") && installed.has("payables")) ||
        (href.startsWith("/me/expenses/") && installed.has("expenseRequests")) ||
        (href === "/expenses" && installed.has("expenseRequests"))
          ? href
          : null,
      amount:
        payroll && !visibility.payrollDetail
          ? null
          : entry.lines.reduce((sum, line) => sum + line.amount, 0n),
    };
  });
  const history = await db.journalExport.findMany({
    where: { companyId: company.id },
    select: historyFields,
    orderBy: { no: "desc" },
  });
  return {
    entries,
    history,
    page,
    pageCount,
    total,
    canExport: company.canExport,
    accounts: company.canExport ? await usedAccounts(db) : [],
  };
}

export async function saveExportNames(db: Db, names: Record<string, string>, options: Writer) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await companyForExport(tx, options);
    const accounts = await usedAccounts(tx);
    for (const account of accounts) {
      if (!Object.hasOwn(names, account.id)) continue;
      const exportName = names[account.id]!.trim() || null;
      if (exportName === account.exportName) continue;
      if (exportName && (exportName.length > 100 || /[\r\n\0]/u.test(exportName)))
        throw new SettingsError("科目名を確認してください");
      await tx.account.update({ where: { id: account.id }, data: { exportName } });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "account.export_name",
        entity: "account",
        entityId: account.id,
        before: { exportName: account.exportName },
        after: { exportName },
      });
    }
  });
}

export async function createJournalExport(db: Db, format: Format, options: Writer) {
  if (format !== "freee" && format !== "yayoi") throw new SettingsError("形式を選んでください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await companyForExport(tx, options);
    const rows = await tx.journalEntry.findMany({
      where: pendingJournalExport,
      select: { id: true, sourceKind: true },
    });
    if (!options.payrollDetail && rows.some((row) => row.sourceKind === "payroll"))
      throw new SettingsError(payrollRequired);
    if (!rows.length) throw new SettingsError("未渡しの仕訳がありません");
    const source = await loadReportSource(tx, options);
    const names = new Map(
      (await usedAccounts(tx)).map((account) => [account.id, account.exportName]),
    );
    const converted = exportRows(source, new Set(rows.map((row) => row.id)), format, names);
    const excluded = new Set(converted.excludedIds);
    const included = rows.filter((row) => !excluded.has(row.id));
    if (!included.length) throw new SettingsError(unsupportedTax);
    const last = await tx.journalExport.findFirst({
      where: { companyId: company.id },
      orderBy: { no: "desc" },
      select: { no: true },
    });
    const no = (last?.no ?? 0) + 1;
    const encoding = format === "freee" ? "utf8" : "sjis";
    const fileName = `${format}_${no}.csv`;
    const csv = encodeCsv(csvText(converted.rows), encoding);
    const zipped = converted.warnings.length > 1;
    const content = zipped
      ? zipFiles([
          { path: fileName, content: csv, contentType: CSV_CONTENT_TYPES[encoding] },
          {
            path: `${format}-warnings_${no}.csv`,
            content: encodeCsv(csvText(converted.warnings), "utf8"),
            contentType: CSV_CONTENT_TYPES.utf8,
          },
        ])
      : csv;
    const batch = await tx.journalExport.create({
      data: {
        id: newId(),
        companyId: company.id,
        actor: options.actor,
        no,
        format,
        count: included.length,
        fileName: zipped ? `${format}_${no}.zip` : fileName,
        content: Buffer.from(content),
        entries: { createMany: { data: included.map((row) => ({ entryId: row.id })) } },
      },
      select: historyFields,
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "journal_export.create",
      entity: "journal_export",
      entityId: batch.id,
      after: batch,
    });
    return { ...batch, remaining: excluded.size };
  });
}

export async function cancelJournalExport(db: Db, id: string, options: Writer) {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await companyForExport(tx, options);
    const last = await tx.journalExport.findFirst({
      where: { companyId: company.id, cancelledAt: null },
      orderBy: { no: "desc" },
      select: historyFields,
    });
    if (last?.id !== id) throw new SettingsError("直近の書き出しだけ取り消せます");
    const cancelledAt = new Date();
    await tx.journalExport.update({ where: { id }, data: { cancelledAt } });
    await tx.journalExportEntry.updateMany({ where: { exportId: id }, data: { cancelledAt } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "journal_export.cancel",
      entity: "journal_export",
      entityId: id,
      before: last,
      after: { cancelledAt },
    });
  });
}

export async function downloadJournalExport(db: Db, id: string, options: Writer) {
  const company = await companyForExport(db, options);
  const file = await db.journalExport.findFirst({
    where: { id, companyId: company.id },
    select: { content: true, fileName: true },
  });
  if (file)
    await appendAuditLog(db, {
      actor: options.actor,
      action: "journal_export.download",
      entity: "journal_export",
      entityId: id,
    });
  return file;
}
