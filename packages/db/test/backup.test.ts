import { describe, expect, it } from "vitest";
import { BACKUP_TABLES, backupTableSpecs, WITHHELD_COLUMNS } from "../src/backup";
import { backupModels } from "../src/generated/backup/models";

const liveOnly = new Set([
  "ChangeEvent",
  "ChangeCursor",
  "WebhookEndpoint",
  "WebhookDelivery",
  // 45 §5: 復元後は接続し直す。認可番号とトークンの照合値も控えに入れない。
  "AiConnection",
  "AiToken",
]);

describe("BACKUP_TABLES", () => {
  it("lists every Prisma model except live feed and delivery state once, under its table name", () => {
    expect(BACKUP_TABLES.map((entry) => entry.model).sort()).toEqual(
      backupModels
        .map((model) => model.name)
        .filter((name) => !liveOnly.has(name))
        .sort(),
    );
    for (const model of backupModels) {
      if (liveOnly.has(model.name)) continue;
      const entry = BACKUP_TABLES.find((item) => item.model === model.name);
      expect(entry?.table, model.name).toBe(model.dbName ?? model.name);
    }
  });

  it("is in foreign-key order (a table only references tables above it or itself)", () => {
    const position = new Map<string, number>(
      BACKUP_TABLES.map((entry, index) => [entry.model, index]),
    );
    for (const model of backupModels) {
      if (liveOnly.has(model.name)) continue;
      for (const field of model.fields) {
        if (field.kind !== "object" || (field.relationFromFields ?? []).length === 0) continue;
        // 受注は見積書を参照するため、この外部キーだけ復元時に遅延させる。
        if (model.name === "Invoice" && field.name === "dealOrder") {
          expect(field.type).toBe("DealOrder");
          continue;
        }
        expect(
          position.get(field.type) ?? Infinity,
          `${model.name}.${field.name} → ${field.type}`,
        ).toBeLessThanOrEqual(position.get(model.name) ?? -1);
      }
    }
  });

  it("withholds columns that exist under those names", () => {
    const specs = new Map(backupTableSpecs().map((spec) => [spec.table, spec]));
    for (const [table, columns] of Object.entries(WITHHELD_COLUMNS)) {
      for (const column of columns) {
        expect(specs.get(table)?.byColumn.has(column), `${table}.${column}`).toBe(true);
      }
    }
  });

  it("knows the columns, primary keys and self references from the schema", () => {
    const specs = new Map(backupTableSpecs().map((spec) => [spec.table, spec]));
    expect(specs.get("company")?.byColumn.get("monthly_adjustments_enabled")?.field).toBe(
      "monthlyAdjustmentsEnabled",
    );
    expect(specs.get("company")?.byColumn.get("attendance_enabled")?.field).toBe(
      "attendanceEnabled",
    );
    expect(specs.get("journal_import")?.byColumn.get("reconciliation")?.type).toBe("Json");
    expect(specs.get("journal_import_item")?.byColumn.get("import_id")?.field).toBe("importId");
    const entries = specs.get("journal_entry");
    expect(entries?.primaryKey).toEqual(["id"]);
    expect(entries?.byColumn.get("fiscal_year_id")).toEqual({
      field: "fiscalYearId",
      column: "fiscal_year_id",
      type: "String",
    });
    expect(entries?.selfReferences.sort()).toEqual(["replacedById", "reversalOfId"]);
    expect(specs.get("journal_line_memo_tag")?.primaryKey).toEqual(["journalLineId", "memoTagId"]);
    expect(specs.get("document")?.selfReferences.slice().sort()).toEqual([
      "relatedEvidenceId",
      "splitParentId",
      "supersedesId",
    ]);
    expect(specs.get("calendar_item")?.byColumn.get("last_notified_on")?.type).toBe("DateTime");
  });
});
