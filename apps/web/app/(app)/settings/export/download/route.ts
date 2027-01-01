import { payrollVisibility } from "@/lib/authz";
import {
  getPrismaClient,
  booksEnabled,
  getSetupProgress,
  loadBackupSource,
  loadDocumentsForArchive,
  loadReportSource,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  buildBackupFiles,
  buildBeancount,
  buildDocumentsArchive,
  compactDate,
  csvText,
  CSV_CONTENT_TYPES,
  encodeCsv,
  fiscalYearOn,
  buildFreeeJournalExport,
  buildYayoiJournalExport,
  isCsvEncoding,
  zipFiles,
  type CsvEncoding,
  type ReportSource,
} from "@niho-finance/reports";
import { redirect } from "next/navigation";
import { actor } from "@/lib/actor";
import { csvResponse, textResponse, zipResponse } from "@/lib/pdf/download";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";
import { authorizeRoute, type MinimumRole } from "@/lib/authz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * freee・弥生・beancount are the exports of the books, open to 閲覧 too; the documents' archive and
 * the backup need 経理 (23-users-and-expenses §3.2). An unknown kind needs 経理 as well.
 */
function downloadMinimum(request: Request): MinimumRole {
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind === "backup") return "payroll";
  return kind === "freee" || kind === "yayoi" || kind === "beancount" ? "viewer" : "accountant";
}

const KINDS = ["freee", "yayoi", "beancount", "documents", "backup"] as const;
type Kind = (typeof KINDS)[number];

function isKind(value: unknown): value is Kind {
  return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

interface Range {
  from: CalendarDate;
  to: CalendarDate;
  fiscalYearNo: number | null;
}

/**
 * The period of a download: `fy=<n>` (that year), `fy=all` (every year), `fy=custom` or no `fy`
 * with `from` / `to` (swapped when reversed), or else the current year. `null` when the dates
 * of a custom period are missing.
 */
function resolveRange(
  params: URLSearchParams,
  source: ReportSource,
  today: CalendarDate,
): Range | null {
  const years = [...source.fiscalYears].sort((a, b) => a.no - b.no);
  const fy = params.get("fy");
  const from = params.get("from");
  const to = params.get("to");
  if (fy === "all") {
    const first = years[0];
    const last = years[years.length - 1];
    return first && last ? { from: first.startDate, to: last.endDate, fiscalYearNo: null } : null;
  }
  if (fy !== null && /^\d{1,4}$/.test(fy)) {
    const year = years.find((candidate) => candidate.no === Number(fy));
    if (year) return { from: year.startDate, to: year.endDate, fiscalYearNo: year.no };
  }
  if (fy === "custom" || from !== null || to !== null) {
    if (!isCalendarDate(from) || !isCalendarDate(to)) return null;
    const [start, end] = from <= to ? [from, to] : [to, from];
    const year = years.find(
      (candidate) => candidate.startDate <= start && candidate.endDate >= end,
    );
    return { from: start, to: end, fiscalYearNo: year?.no ?? null };
  }
  const year = fiscalYearOn(years, today);
  return year ? { from: year.startDate, to: year.endDate, fiscalYearNo: year.no } : null;
}

const JST_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** `20261028-2015` (JST) for the backup's file name. */
function stamp(now: Date): string {
  const parts = Object.fromEntries(
    JST_PARTS.formatToParts(now).map((part) => [part.type, part.value]),
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}${parts.month}${parts.day}-${hour}${parts.minute}`;
}

function encodingOf(params: URLSearchParams, fallback: CsvEncoding): CsvEncoding {
  const value = params.get("encoding");
  return isCsvEncoding(value) ? value : fallback;
}

/**
 * `GET /settings/export/download?kind=freee|yayoi|beancount|documents|backup` (14-reports §10):
 * the journal for freee / 弥生, beancount, the documents' archive and the backup. Every download
 * is written to the audit log (`export.download`).
 */
export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute(downloadMinimum(request));
  if (denied) return denied;
  const prisma = getPrismaClient();
  if (!(await getSetupProgress(prisma)).ready) redirect("/setup");

  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  if (kind !== "documents" && kind !== "backup" && !(await booksEnabled(prisma)))
    return new Response(null, { status: 404 });
  if (!isKind(kind)) redirect("/settings/export?error=kind");
  const audit = { actor: await actor() };

  if (kind === "backup") {
    const now = new Date();
    const files = await buildBackupFiles(await loadBackupSource(prisma), { now });
    const zip = zipFiles(files);
    await recordExport(prisma, { kind, format: "zip" }, audit);
    return zipResponse(zip, `backup_${stamp(now)}.zip`);
  }

  const source = await loadReportSource(prisma, await payrollVisibility());
  const range = resolveRange(params, source, todayInJapan());
  if (!range) redirect("/settings/export?error=period");
  const name = `${compactDate(range.from)}-${compactDate(range.to)}`;
  const logged = { fiscalYearNo: range.fiscalYearNo, from: range.from, to: range.to };

  /** The import file; with the list of the vouchers left out of it, a zip of the two. */
  const journalFile = async (
    { rows, warnings }: { rows: string[][]; warnings: string[][] },
    encoding: CsvEncoding,
  ): Promise<Response> => {
    const content = encodeCsv(csvText(rows), encoding);
    const fileName = `${kind}_${name}.csv`;
    const zipped = warnings.length > 1;
    await recordExport(
      prisma,
      { kind, format: zipped ? "zip" : "csv", encoding, ...logged },
      audit,
    );
    if (!zipped) return csvResponse(content, fileName, CSV_CONTENT_TYPES[encoding]);
    const zip = zipFiles([
      { path: fileName, content, contentType: CSV_CONTENT_TYPES[encoding] },
      {
        path: `${kind}-warnings_${name}.csv`,
        content: encodeCsv(csvText(warnings), "utf8"),
        contentType: CSV_CONTENT_TYPES.utf8,
      },
    ]);
    return zipResponse(zip, `${kind}_${name}.zip`);
  };

  switch (kind) {
    case "freee": {
      const encoding = encodingOf(params, "utf8");
      return journalFile(buildFreeeJournalExport(source, range), encoding);
    }
    case "yayoi": {
      const encoding = encodingOf(params, "sjis");
      return journalFile(buildYayoiJournalExport(source, range), encoding);
    }
    case "beancount": {
      const text = buildBeancount(source, { from: range.from, to: range.to });
      await recordExport(prisma, { kind, format: "beancount", ...logged }, audit);
      return textResponse(text, `ledger_${name}.beancount`, "text/plain; charset=utf-8");
    }
    case "documents": {
      const documents = await loadDocumentsForArchive(prisma, { from: range.from, to: range.to });
      // The files come from the evidence storage (S6, lib/storage); one that is missing there
      // stays in the index and is left out of the zip.
      const storage = getDocumentStorage();
      const archive = await buildDocumentsArchive(documents, {
        fetchFile: async (document) => {
          try {
            return await storage.read(document.storageKey);
          } catch (error) {
            if (error instanceof StoredFileNotFoundError) return null;
            throw error;
          }
        },
      });
      await recordExport(prisma, { kind, format: "zip", ...logged }, audit);
      return zipResponse(archive.zip, `documents_${name}.zip`);
    }
  }
}
