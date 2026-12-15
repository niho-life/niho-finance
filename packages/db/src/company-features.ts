import { CORPORATE_SEGMENT_CODE, type JournalLineInput } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { lockSettings, runInTransaction } from "./transaction";

export function usesSegments(segments: readonly { isActive: boolean }[]) {
  return segments.filter((segment) => segment.isActive).length >= 2;
}

function activeSegments(db: Db) {
  return db.segment.findMany({
    where: { isActive: true },
    take: 2,
    select: { id: true, code: true, isActive: true },
  });
}

export async function getCompanyFeatures(db: Db) {
  const today = toDbDate(todayInJapan());
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { preapprovalEnabled: true, laborInsuranceNumber: true },
  });
  const segments = await activeSegments(db);
  const employee = await db.employee.findFirst({
    where: { kind: "employee", isActive: true, OR: [{ leftOn: null }, { leftOn: { gte: today } }] },
    select: { id: true },
  });
  return {
    segments: usesSegments(segments),
    preapproval: company?.preapprovalEnabled ?? false,
    employeeSelfService: employee !== null,
    annualLaborRenewal: Boolean(company?.laborInsuranceNumber),
  };
}

export async function newEntrySegmentOverride(db: Db): Promise<string | null> {
  const segments = await activeSegments(db);
  if (usesSegments(segments)) return null;
  return segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null;
}

export function applyNewEntrySegment<T extends Partial<Pick<JournalLineInput, "segmentId">>>(
  lines: readonly T[],
  segmentId: string | null,
) {
  return segmentId ? lines.map((line) => ({ ...line, segmentId })) : lines;
}

export function savePreapprovalEnabled(db: Db, enabled: boolean, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, preapprovalEnabled: true },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    if (before.preapprovalEnabled === enabled) return;
    await tx.company.update({ where: { id: before.id }, data: { preapprovalEnabled: enabled } });
    await appendAuditLog(tx, {
      actor,
      action: "company.preapproval",
      entity: "company",
      entityId: before.id,
      before: { preapprovalEnabled: before.preapprovalEnabled },
      after: { preapprovalEnabled: enabled },
    });
  });
}
