import { randomUUID } from "node:crypto";
import banks from "zengin-code";
import { expect } from "vitest";
import {
  saveEmployeeBankAccount,
  createTransferBatch,
  downloadTransferBatch,
  loadTransferOptions,
  type PrismaClient,
} from "../../src";
import { day, owner } from "./feature-database";

export async function transfer(
  db: PrismaClient,
  employeeId: string,
  walletId: string,
  runId?: string,
) {
  const bank = Object.values(banks).find((row) => Object.keys(row.branches).length > 0)!;
  const branch = Object.values(bank.branches)[0]!;
  await saveEmployeeBankAccount(
    db,
    employeeId,
    {
      kind: "bank",
      bankCode: bank.code,
      branchCode: branch.code,
      bankType: "ordinary",
      bankNumber: "0000009",
      bankHolder: "ｶｸｳ ﾊﾅｺ",
    },
    owner.actor,
  );
  const kind = runId ? "payroll" : "general";
  const { rows } = await loadTransferOptions(db, kind, runId, undefined, owner);
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  expect(row.problem).toBeNull();
  expect(row.settingsHref).toBe(runId ? "/payroll/employees/" + employeeId : "/employees");
  const id = await createTransferBatch(
    db,
    {
      kind,
      runId,
      walletId,
      refs: [row.ref],
      expectedTotal: String(row.amount),
      transferDate: day,
      requestKey: randomUUID(),
      sender: {
        clientCode: "0000012345",
        bankCode: "9998",
        branchCode: "998",
        accountNumber: "0000001",
        accountType: "ordinary",
        holderKana: "ｶｸｳ",
      },
    },
    owner.actor,
    owner,
  );
  const file = await downloadTransferBatch(db, id, owner.actor, owner);
  expect(file?.fileName).toBe((runId ? "kyuyo" : "furikomi") + "-20261225-1.txt");
  expect(file?.bytes.toString("ascii")).toContain(String(row.amount).padStart(10, "0"));
}
