import { CORPORATE_SEGMENT_CODE, type JournalLineInput } from "@niho-finance/ledger";
import { z } from "zod";
import { optionalSignedYen } from "./schemas";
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
  const activeEmployment = {
    isActive: true,
    OR: [{ leftOn: null }, { leftOn: { gte: today } }],
  };
  const [company, segments, employee, linkedAccounting] = await Promise.all([
    db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { preapprovalEnabled: true, laborInsuranceNumber: true },
    }),
    activeSegments(db),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee" },
      select: { id: true },
    }),
    db.user.findFirst({
      where: {
        isActive: true,
        role: { in: ["owner", "accountant"] },
        employee: activeEmployment,
      },
      select: { id: true },
    }),
  ]);
  return {
    segments: usesSegments(segments),
    preapproval: company?.preapprovalEnabled ?? false,
    employeeSelfService: employee !== null,
    yearEndSelfService: employee !== null || linkedAccounting !== null,
    laborRegisters: employee !== null,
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

export async function getPreapprovalSettings(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { preapprovalEnabled: true, preapprovalThreshold: true },
  });
  return {
    enabled: company?.preapprovalEnabled ?? false,
    threshold: company?.preapprovalThreshold ?? null,
  };
}

export function savePreapprovalEnabled(
  db: Db,
  enabled: boolean,
  actor: string,
  thresholdInput?: unknown,
) {
  const preapprovalEnabled = z.boolean().parse(enabled);
  const threshold = optionalSignedYen("事前申請を求める金額")
    .refine((amount) => amount === null || amount > 0n, "金額は 1 円以上にしてください")
    .parse(thresholdInput);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, preapprovalEnabled: true, preapprovalThreshold: true },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    const preapprovalThreshold =
      thresholdInput === undefined ? before.preapprovalThreshold : threshold;
    if (
      before.preapprovalEnabled === enabled &&
      before.preapprovalThreshold === preapprovalThreshold
    )
      return;
    const data = { preapprovalEnabled, preapprovalThreshold };
    await tx.company.update({ where: { id: before.id }, data });
    await appendAuditLog(tx, {
      actor,
      action: "company.preapproval",
      entity: "company",
      entityId: before.id,
      before,
      after: data,
    });
  });
}
