import { createHash } from "node:crypto";
import {
  buildFilingChecks,
  ETAX_STATEMENTS,
  hot010SourceRows,
  FILING_DEADLINE_KEY,
  FILING_PREPARATION,
  FILING_RECEIPTS,
  FILING_TASK_GROUPS,
  filingCsv,
  filingReceipts,
  filingTaskGroups,
  type FilingReceiptKey,
  type FilingTaskKey,
} from "@niho-finance/reports";
import { z } from "zod";
import { loadBusinessOverviewFiling } from "./business-overview-filing";
import { appendAuditLog, type Db } from "./audit";
import { markFilingDeadline, syncCalendarItems } from "./calendar";
import { lockFiscalYears } from "./closing";
import { loadConsumptionFiling } from "./consumption-filing";
import { loadCorporateFiling } from "./corporate-filing";
import { SettingsError } from "./errors";
import { setExpenseEvidenceDecision } from "./evidence-review";
import { loadFinancialStatementsSource } from "./financial-statements-query";
import type { WriteOptions } from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const stepNames = FILING_TASK_GROUPS.flatMap((group) => group.tasks.map((task) => task.key));
const preparationNames = FILING_PREPARATION.map((item) => item.key);
const receiptNames = FILING_RECEIPTS.map((item) => item.key);
const recordSchema = z.object({ at: z.iso.datetime(), by: z.string(), revision: z.string() });
const receiptSchema = recordSchema.extend({ documentId: z.string().min(1).max(64) });
const filingMethod = z.enum(["self", "tax_accountant"]);
const stateSchema = z.object({
  method: filingMethod.default("self"),
  steps: z.partialRecord(z.enum(stepNames), recordSchema).default({}),
  receipts: z.partialRecord(z.enum(receiptNames), receiptSchema).default({}),
  paid: recordSchema.optional(),
});
type FilingProgress = z.infer<typeof stateSchema>;
const changeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("method"), method: filingMethod }),
  z.object({ kind: z.literal("preparation"), key: z.enum(preparationNames), checked: z.boolean() }),
  z.object({ kind: z.literal("task"), key: z.enum(stepNames), checked: z.boolean() }),
  z.object({
    kind: z.literal("receipt"),
    key: z.enum(receiptNames),
    documentId: z.string().min(1).max(64),
  }),
  z.object({ kind: z.literal("paid"), checked: z.boolean() }),
]);

function stillCurrent<K extends FilingTaskKey>(state: FilingProgress, key: K, revision: string) {
  return state.steps[key]?.revision === revision;
}

async function filingPreparation(db: Db) {
  const first = await db.fiscalYear.findFirst({
    orderBy: { no: "asc" },
    select: { id: true, no: true },
  });
  const items = first
    ? await db.calendarItem.findMany({
        where: { fiscalYearId: first.id, ruleKey: { in: preparationNames } },
        select: { id: true, ruleKey: true, completedAt: true, completedBy: true },
      })
    : [];
  return {
    first,
    items: FILING_PREPARATION.map((rule) => ({
      ...rule,
      completedAt: items.find((item) => item.ruleKey === rule.key)?.completedAt ?? null,
      completedBy: items.find((item) => item.ruleKey === rule.key)?.completedBy ?? null,
    })),
  };
}

export async function loadFilingWorkflow(db: Db, fiscalYearId: string) {
  const year = await db.fiscalYear.findUnique({
    where: { id: fiscalYearId },
    select: { filingProgress: true, status: true },
  });
  if (!year) throw new SettingsError("会計期間が見つかりません");
  const source = await loadFinancialStatementsSource(db);
  const approvalDate =
    source.fiscalYears.find((fiscalYear) => fiscalYear.id === fiscalYearId)?.statementSettings
      ?.shareholdersMeetingOn ?? null;
  const data = await loadCorporateFiling(db, fiscalYearId, source);
  if (!data.filing) return null;
  const consumptionData = await loadConsumptionFiling(db, fiscalYearId, source);
  const consumption = consumptionData?.filing ?? null;
  const overview = await loadBusinessOverviewFiling(db, fiscalYearId, {
    source,
    report: data.statements,
  });
  const previousId = data.statements.previousFiscalYear?.id;
  const previous = previousId ? (await loadCorporateFiling(db, previousId, source)).filing : null;
  const checks = buildFilingChecks({
    source,
    statements: data.statements,
    corporate: data.filing,
    inputs: data.inputs,
    previousInput: data.previous,
    previousCorporate: previous,
    consumption,
  });
  const revision = createHash("sha256")
    .update(filingCsv([...data.filing.sections, overview]))
    .update(
      JSON.stringify(
        ETAX_STATEMENTS.map((statement) => hot010SourceRows(data.statements, statement)),
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
      ),
    )
    .update(consumption ? filingCsv(consumption.sections) : "")
    .update(approvalDate ?? "")
    .update(
      JSON.stringify(checks.checks, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    )
    .digest("hex");
  const progress = stateSchema.parse(year.filingProgress ?? {});
  const preparation = await filingPreparation(db);
  const filingScope = {
    municipality: data.filing.sections.some((section) => section.id === "municipality"),
    consumption: consumption !== null,
  };
  const scopes = filingReceipts(filingScope);
  const documents = await db.document.findMany({
    where: {
      id: { in: Object.values(progress.receipts).map((record) => record.documentId) },
      status: { not: "voided" },
    },
    select: { id: true, originalName: true },
  });
  const receipts = scopes.map((scope) => ({
    ...scope,
    recorded: progress.receipts[scope.key] ?? null,
    document:
      documents.find((file) => file.id === progress.receipts[scope.key]?.documentId) ?? null,
  }));
  return {
    ...checks,
    revision,
    closed: year.status === "closed",
    preparation,
    progress,
    groups: filingTaskGroups(filingScope),
    receipts,
    consumption,
    overview,
    consumptionInputs: consumptionData?.inputs ?? null,
    corporate: data.filing,
    inputs: data.inputs,
    statements: data.statements,
    approvalDate,
    hasConsumption: consumption !== null,
    completeReceipts: receipts.every((item) => item.document !== null),
  };
}

async function requiredDeadline(tx: Tx, yearId: string, ruleKey: string, options: WriteOptions) {
  const find = () =>
    tx.calendarItem.findUnique({
      where: { fiscalYearId_ruleKey: { fiscalYearId: yearId, ruleKey } },
    });
  const existing = await find();
  if (existing) return existing;
  await syncCalendarItems(tx, options);
  const calendar = await find();
  if (!calendar) throw new SettingsError("申告の期限が見つかりません");
  return calendar;
}

export async function saveFilingWorkflow(
  db: Db,
  yearId: string,
  input: unknown,
  options: WriteOptions,
) {
  const change = changeSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    // Calendar completion and fiscal-year edits both use this order.
    await lockSettings(tx, "fiscalYears");
    if (change.kind === "preparation") {
      const first = await tx.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { id: true } });
      if (!first) throw new SettingsError("会計期間が見つかりません");
      const item = await requiredDeadline(tx, first.id, change.key, options);
      await markFilingDeadline(tx, item.id, change.checked, options);
      return;
    }
    await lockFiscalYears(tx, [yearId]);
    const workflow = await loadFilingWorkflow(tx, yearId);
    if (!workflow) throw new SettingsError("この期の申告様式はありません");
    const { preparation, progress, revision } = workflow;
    if (
      (change.kind === "task" || change.kind === "receipt" || change.kind === "paid") &&
      !workflow.closed
    ) {
      throw new SettingsError("会計期間を締めてから、申告の完了や受信通知を記録してください");
    }
    const next: FilingProgress = {
      ...progress,
      steps: { ...progress.steps },
      receipts: { ...progress.receipts },
    };
    const record = { at: new Date().toISOString(), by: options.actor, revision };
    if (
      (change.kind === "task" && change.checked) ||
      change.kind === "receipt" ||
      (change.kind === "paid" && change.checked)
    ) {
      if (!workflow.ready)
        throw new SettingsError("転記前の検算で合わない項目と入力待ちを確認してください");
      if (preparation.items.some((item) => !item.completedAt))
        throw new SettingsError("電子申告の準備を済ませてください");
    }
    switch (change.kind) {
      case "method":
        if (progress.method === change.method) return;
        next.method = change.method;
        break;
      case "task": {
        const group = workflow.groups.find((section) =>
          section.tasks.some((task) => task.key === change.key),
        );
        if (!group) throw new SettingsError("この期に該当する手順を選んでください");
        if (change.checked && change.key.endsWith("-send") && !workflow.approvalDate) {
          throw new SettingsError(
            "計算書類の承認日を決算書の設定に記録してから署名・送信してください",
          );
        }
        const keys = group.tasks.map((task) => task.key);
        const index = keys.indexOf(change.key);
        if (change.checked) {
          if (keys.slice(0, index).some((key) => !stillCurrent(progress, key, revision))) {
            throw new SettingsError("同じ申告の手順を上から確認してください");
          }
          if (stillCurrent(progress, change.key, revision)) return;
          next.steps[change.key] = record;
        } else {
          if (!keys.slice(index).some((key) => progress.steps[key])) return;
          for (const key of keys.slice(index)) delete next.steps[key];
        }
        break;
      }
      case "receipt": {
        if (!workflow.approvalDate) {
          throw new SettingsError(
            "計算書類の承認日を決算書の設定に記録してから受信通知を保存してください",
          );
        }
        const scope = workflow.receipts.find((item) => item.key === change.key);
        const group = workflow.groups.find((item) => item.key === scope?.group);
        const last = group?.tasks.at(-1);
        if (!scope || !last || !stillCurrent(progress, last.key, revision)) {
          throw new SettingsError("署名・送信を済ませてから、受信通知を保存してください");
        }
        const document = await tx.document.findFirst({
          where: { id: change.documentId, status: "inbox", mime: "application/pdf", kind: "other" },
          select: { id: true },
        });
        if (!document) throw new SettingsError("有効な受信通知 PDF を選んでください");
        if (scope.document?.id === document.id && scope.recorded?.revision === revision) return;
        await setExpenseEvidenceDecision(
          tx,
          document.id,
          { decision: false, reason: "電子申告の受信通知" },
          options.actor,
        );
        next.receipts[change.key] = { ...record, documentId: document.id };
        if (workflow.receipts.every((item) => item.key === change.key || item.document !== null)) {
          const deadline = await requiredDeadline(tx, yearId, FILING_DEADLINE_KEY, options);
          await markFilingDeadline(tx, deadline.id, true, options);
        }
        break;
      }
      case "paid": {
        if (change.checked && !workflow.approvalDate) {
          throw new SettingsError(
            "計算書類の承認日を決算書の設定に記録してから納付を記録してください",
          );
        }
        if (change.checked && !workflow.completeReceipts)
          throw new SettingsError("対象の受信通知をすべて保存してください");
        if (Boolean(progress.paid) === change.checked) return;
        const deadline = await requiredDeadline(tx, yearId, "annual.tax-return", options);
        if (change.checked) {
          next.paid = record;
          await markFilingDeadline(tx, deadline.id, true, options);
        } else {
          delete next.paid;
          await markFilingDeadline(tx, deadline.id, false, options);
        }
        break;
      }
    }
    await tx.fiscalYear.update({ where: { id: yearId }, data: { filingProgress: next } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: `filing.${change.kind}.update`,
      entity: "fiscal_year",
      entityId: yearId,
      before: progress,
      after: next,
    });
  });
}

export type { FilingReceiptKey, FilingTaskKey };
