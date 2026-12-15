import { CORPORATE_SEGMENT_CODE } from "@niho-finance/ledger";
import type { SegmentAllocationWeights } from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

const weightsSchema = z.record(z.string().min(1), z.number().int().min(0).max(10_000));

export async function loadSegmentAllocation(
  db: Db,
  fiscalYearId: string,
): Promise<SegmentAllocationWeights | null> {
  const row = await db.segmentAllocation.findUnique({ where: { fiscalYearId } });
  return row ? weightsSchema.parse(row.weights) : null;
}

export async function saveSegmentAllocation(
  db: Db,
  fiscalYearId: string,
  raw: SegmentAllocationWeights,
  options: WriteOptions,
) {
  const weights = Object.fromEntries(
    Object.entries(weightsSchema.parse(raw))
      .filter(([, weight]) => weight > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  if (Object.values(weights).reduce((sum, weight) => sum + weight, 0) !== 10_000) {
    throw new SettingsError("比率の合計を100%にしてください");
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "segmentAllocation");
    const year = await tx.fiscalYear.findUnique({
      where: { id: fiscalYearId },
      select: { id: true },
    });
    if (!year) throw new SettingsError("会計期間を選び直してください");
    const segments = await tx.segment.findMany({
      where: { id: { in: Object.keys(weights) }, code: { not: CORPORATE_SEGMENT_CODE } },
      select: { id: true },
    });
    if (segments.length !== Object.keys(weights).length)
      throw new SettingsError("セグメントを選び直してください");
    const before = await tx.segmentAllocation.findUnique({ where: { fiscalYearId } });
    if (
      before &&
      Object.entries(weightsSchema.parse(before.weights))
        .sort(([a], [b]) => a.localeCompare(b))
        .every(([key, value]) => weights[key] === value)
    )
      return;
    const after = await tx.segmentAllocation.upsert({
      where: { fiscalYearId },
      update: { weights },
      create: { id: newId(), fiscalYearId, weights },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "segment_allocation.save",
      entity: "segment_allocation",
      entityId: after.id,
      before,
      after,
    });
  });
}
