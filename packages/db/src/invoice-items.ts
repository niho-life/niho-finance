import {
  CUSTOMER_DOCUMENT_TYPES,
  SALES_TAX_CATEGORY_CHOICES,
  priceHundredths,
} from "@niho-finance/ledger";
import { csvText } from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { safe } from "./csv-safe";
import { readDocumentCsvTable, previewToken, TAX_CODE } from "./document-csv";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { issuedInvoiceItems, readLines } from "./invoices";
import type { InvoiceItem } from "./prisma";
import { invoiceItemSchema, type InvoiceItemValues } from "./schemas/invoicing";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const key = (name: string) => name.normalize("NFKC").trim();
const orderBy = [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }] as const;
export async function listInvoiceItems(db: Db, query = "") {
  const items = await db.invoiceItem.findMany({ orderBy: [...orderBy] });
  const term = key(query).toLowerCase();
  return term
    ? items.filter(
        (item) =>
          key(item.name).toLowerCase().includes(term) || item.code?.toLowerCase().includes(term),
      )
    : items;
}

export async function getInvoiceItem(db: Db, id: string) {
  return db.invoiceItem.findUnique({ where: { id } });
}

export async function previousInvoiceItems(db: Db, now = new Date()) {
  const since = new Date(now);
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  const [items, documents] = await Promise.all([
    listInvoiceItems(db),
    db.invoice.findMany({
      where: {
        ...issuedInvoiceItems,
        docType: { in: [...CUSTOMER_DOCUMENT_TYPES] },
        // A 前受金 is an amount without a quantity or a price (18 §20).
        advance: false,
        issuedAt: { gte: since, lte: now },
      },
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      select: { lines: true, pricesIncludeTax: true },
    }),
  ]);
  const registered = new Set(items.map((item) => key(item.name)));
  const candidates = new Map<string, InvoiceItemValues & { count: number }>();
  for (const document of documents) {
    for (const line of readLines(document.lines)) {
      if (line.kind === "text" || (priceHundredths(line.unitPrice) ?? -1n) < 0n) continue;
      const name = key(line.name);
      if (registered.has(name)) continue;
      const found = candidates.get(name);
      if (found) found.count++;
      else {
        const parsed = invoiceItemSchema.safeParse({
          ...line,
          pricesIncludeTax: document.pricesIncludeTax,
        });
        if (parsed.success) candidates.set(name, { ...parsed.data, count: 1 });
      }
    }
  }
  return [...candidates.values()].sort((a, b) => b.count - a.count).slice(0, 50);
}

async function store(tx: Tx, actor: string, data: InvoiceItemValues, before?: InvoiceItem) {
  const after = before
    ? await tx.invoiceItem.update({ where: { id: before.id }, data })
    : await tx.invoiceItem.create({ data: { ...data, id: newId() } });
  const action = !before
    ? "create"
    : before.isActive === after.isActive
      ? "update"
      : after.isActive
        ? "restore"
        : "stop";
  await appendAuditLog(tx, {
    entity: "invoice_item",
    entityId: after.id,
    action: "invoice_item." + action,
    actor,
    before,
    after,
  });
  return after;
}

function collision(item: InvoiceItemValues, other: InvoiceItemValues) {
  if (!item.isActive || !other.isActive) return undefined;
  if (key(item.name) === key(other.name))
    return { field: "name", message: "使用中の品名が重なっています" };
  if (item.code && item.code === other.code)
    return { field: "code", message: "使用中のコードが重なっています" };
  return undefined;
}

export async function saveInvoiceItem(db: Db, input: unknown, actor: string, id?: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "invoiceItems");
    const before = id ? await getInvoiceItem(tx, id) : null;
    if (id && !before) throw new SettingsError("品目が見つかりません");
    const patch = z.record(z.string(), z.unknown()).parse(input);
    const data = invoiceItemSchema.parse({ ...before, ...patch });
    for (const other of await listInvoiceItems(tx)) {
      if (other.id === id) continue;
      const found = collision(data, other);
      if (found) throw new SettingsError(found.message, { field: found.field });
    }
    return store(tx, actor, data, before ?? undefined);
  });
}

export async function registerPreviousInvoiceItems(db: Db, names: string[], actor: string) {
  if (!names.length) throw new SettingsError("登録する品目を選んでください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "invoiceItems");
    const candidates = await previousInvoiceItems(tx);
    const selected = new Set(names);
    const rows = candidates.filter((item) => selected.has(item.name));
    if (rows.length !== names.length)
      throw new SettingsError("候補が変わりました。選び直してください");
    for (const { count: _, ...data } of rows) await store(tx, actor, data);
    return rows.length;
  });
}

const columns = ["品名", "コード", "単価", "単価の税", "単位", "税区分", "状態"];
const taxLabel = (code: string) =>
  SALES_TAX_CATEGORY_CHOICES.find((c) => c.code === code)?.label ?? code;
export function exportInvoiceItemsCsv(items: InvoiceItemValues[]) {
  return (
    "\uFEFF" +
    csvText([
      columns,
      ...items.map((item) => [
        safe(item.name),
        safe(item.code),
        item.unitPrice,
        item.pricesIncludeTax === null ? "" : item.pricesIncludeTax ? "税込" : "税抜",
        safe(item.unit),
        taxLabel(item.taxCategoryCode),
        item.isActive ? "使用中" : "停止中",
      ]),
    ])
  );
}

function parseRow(cells: string[]) {
  if (cells.length !== columns.length) throw new SettingsError("列数を確かめてください");
  const [name, code, unitPrice, tax, unit, category, state] = cells.map((cell) =>
    cell.trim().replace(/^'(?=[=+@-])/u, ""),
  );
  if (state !== "使用中" && state !== "停止中")
    throw new SettingsError("状態は使用中か停止中にしてください");
  if (tax && tax !== "税込" && tax !== "税抜")
    throw new SettingsError("単価の税は税込か税抜にしてください");
  if (!unitPrice && tax) throw new SettingsError("単価がないときは単価の税を空にしてください");
  return invoiceItemSchema.parse({
    name,
    code,
    unitPrice,
    unit,
    pricesIncludeTax: tax ? tax === "税込" : null,
    taxCategoryCode: TAX_CODE[category!.normalize("NFKC")] ?? category,
    isActive: state === "使用中",
  });
}

async function plan(db: Db, bytes: Uint8Array) {
  const { table } = readDocumentCsvTable(bytes);
  const [header, ...body] = table;
  if (header?.length !== columns.length || !columns.every((col, i) => col === header[i]?.trim()))
    throw new SettingsError("書き出した CSV と同じ列名・順番にしてください");
  const rows = body
    .map((cells, i) => ({ cells, row: i + 2 }))
    .filter((r) => r.cells.some((cell) => cell.trim()));
  if (!rows.length || rows.length > 1000)
    throw new SettingsError("1〜1,000 行の CSV を選んでください");
  const items = await listInvoiceItems(db);
  const errors: { row: number; message: string }[] = [];
  const targets = new Set<string>();
  const changes: { row: number; data: InvoiceItemValues; before?: InvoiceItem }[] = [];
  const counts = { add: 0, update: 0, unchanged: 0 };
  for (const { cells, row } of rows) {
    try {
      const data = parseRow(cells);
      const byCode = data.code ? items.filter((item) => item.code === data.code) : [];
      // A code written into an exported file for the first time is found by its name.
      const matches = byCode.length
        ? byCode
        : items.filter((item) => key(item.name) === key(data.name));
      const before = matches.find((item) => item.isActive) ?? matches[0];
      if (matches.length > 1 && !before?.isActive)
        throw new SettingsError("停止中の品目が複数あります");
      if (before) {
        if (targets.has(before.id)) throw new SettingsError("同じ品目が複数の行にあります");
        targets.add(before.id);
        if (
          Object.entries(data).every(
            ([field, value]) => before[field as keyof InvoiceItemValues] === value,
          )
        ) {
          counts.unchanged++;
          continue;
        }
        counts.update++;
      } else counts.add++;
      changes.push({ row, data, ...(before && { before }) });
    } catch (error) {
      if (error instanceof z.ZodError) errors.push({ row, message: error.issues[0]!.message });
      else if (error instanceof SettingsError) errors.push({ row, message: error.message });
      else throw error;
    }
  }
  const replaced = new Set(changes.map((c) => c.before?.id));
  const final: InvoiceItemValues[] = items.filter((item) => !replaced.has(item.id));
  for (const { row, data } of changes) {
    const other = final.find((item) => collision(item, data));
    const found = other && collision(other, data);
    if (found) errors.push({ row, message: found.message });
    else final.push(data);
  }
  return { changes, preview: { ...counts, errors, token: previewToken(bytes, changes) } };
}

export async function previewInvoiceItemsCsv(db: Db, bytes: Uint8Array) {
  return (await plan(db, bytes)).preview;
}

export async function importInvoiceItemsCsv(
  db: Db,
  bytes: Uint8Array,
  token: string,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "invoiceItems");
    const { changes, preview } = await plan(tx, bytes);
    if (preview.errors.length || token !== preview.token)
      throw new SettingsError("CSV の内容をもう一度確かめてください");
    // Release the old names before exchanging them between rows in the same file.
    const ids = changes.flatMap(({ before }) => (before?.isActive ? [before.id] : []));
    if (ids.length)
      await tx.invoiceItem.updateMany({ where: { id: { in: ids } }, data: { isActive: false } });
    for (const { data, before } of changes) await store(tx, actor, data, before);
    return preview;
  });
}
