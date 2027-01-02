import { z } from "zod";
import banks from "zengin-code";
import { appendAuditLog, type Db } from "./audit";
import { personalDataCipher } from "./crypto";
import { SettingsError } from "./errors";
import { normalizeTransferKana } from "./partner-directory";
import { lockSettings, runInTransaction } from "./transaction";

export const employeeBankChangeSchema = z.object({
  kind: z.literal("bank"),
  bankCode: z.string().regex(/^\d{4}$/, "金融機関を公式の一覧から選んでください"),
  branchCode: z.string().regex(/^\d{3}$/, "支店を公式の一覧から選んでください"),
  bankType: z.enum(["ordinary", "current"]),
  bankNumber: z
    .string()
    .trim()
    .transform((value) => value.normalize("NFKC").replace(/[-\s]/g, ""))
    .pipe(z.string().regex(/^\d{7}$/, "口座番号を入力してください")),
  bankHolder: z
    .string()
    .trim()
    .min(1, "口座名義を入力してください")
    .max(100)
    .transform(normalizeTransferKana)
    .pipe(
      z
        .string()
        .max(30)
        .regex(/^[0-9A-Z .()\-ｦ-ﾟ]+$/, "口座名義のカナを確認してください"),
    ),
});

export function verifiedEmployeeBank(input: unknown) {
  const value = employeeBankChangeSchema.parse(input);
  const bank = banks[value.bankCode];
  const branch = bank?.branches[value.branchCode];
  if (!bank || !branch) throw new SettingsError("金融機関と支店を公式の一覧から選んでください");
  return { ...value, bankName: bank.name, bankBranch: branch.name };
}

export async function writeEmployeeBankProfile(
  db: Db,
  employeeId: string,
  input: unknown,
  actor: string,
) {
  const value = verifiedEmployeeBank(input);
  const bankMasked = `${value.bankName} ${value.bankBranch} ${value.bankType === "ordinary" ? "普通" : "当座"} ••••${value.bankNumber.slice(-4)}`;
  const { kind: _kind, ...stored } = value;
  const bankEncrypted = personalDataCipher().encrypt(JSON.stringify(stored), {
    id: employeeId,
    field: "employee_bank_account",
  });
  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    select: { kind: true },
  });
  if (!employee) throw new SettingsError("従業員を選び直してください");
  const before = await db.employeeProfile.findUnique({
    where: { employeeId },
    select: { bankMasked: true },
  });
  await db.employeeProfile.upsert({
    where: { employeeId },
    create: {
      employeeId,
      employmentType: employee.kind === "officer" ? "officer" : "permanent",
      checklist: {},
      bankEncrypted,
      bankMasked,
    },
    update: { bankEncrypted, bankMasked },
  });
  await appendAuditLog(db, {
    actor,
    action: "employee_profile.change",
    entity: "employee",
    entityId: employeeId,
    before: { bankMasked: before?.bankMasked ?? null },
    after: { bankMasked },
  });
}

export function saveEmployeeBankAccount(db: Db, employeeId: string, input: unknown, actor: string) {
  const value = verifiedEmployeeBank(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await writeEmployeeBankProfile(tx, employeeId, value, actor);
  });
}
