import { ATTENDANCE_COLUMNS } from "@niho-finance/payroll";
import { describe, expect, it } from "vitest";
import {
  attendanceTemplate,
  closeAttendance,
  listOwnPayrollDeliveries,
  loadOwnPayrollDelivery,
  listOwnProfileChanges,
  ownEmployeeProfile,
  previewAttendance,
  registerFirstOwner,
  requestOwnProfileChange,
  resolveUserAccess,
  saveAttendance,
  importEmployeeCsv,
  loadBonusDraft,
  loadPayrollDraft,
  loadPayrollFilings,
  loadResidentTaxYear,
  loadYearEnd,
  newId,
  previewAttendanceClosing,
  previewEmployeeCsv,
  punch,
  saveDirectoryEmployee,
  setCompanyFeature,
  todayInJapan,
  updateEmployee,
} from "../src";
import { loadInitialLaborFilings } from "../src/labor-insurance";
import { feePayeeHeadcount } from "../src/payable-withholding";
import { workerRosterFields } from "../src/labor-registers";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { emptyTestPrisma, testPrisma } from "./support/prisma";

const options = { actor: "owner@example.com", role: "owner" } as const;
const person = { name: "架空 花子", kind: "employee", hiredOn: "2026-11-30" } as const;
const payroll = {
  ...person,
  birthDate: "1990-01-01",
  basePay: 250000n,
  commuteAllowance: 0n,
  socialInsured: false,
  employmentInsured: false,
  taxColumn: "kou",
  dependents: 0,
  residentTax: 0n,
};

async function directory(tx: Tx) {
  await setCompanyFeature(tx, "attendance", true, options);
  await setCompanyFeature(tx, "payroll", false, options);
}

async function withDirectory(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback");
  await expect(
    testPrisma().$transaction(async (tx) => {
      await directory(tx);
      await run(tx);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("給与を使わない会社の従業員", () => {
  it("利用者がいない会社で最初の管理者を登録し、従業員の登録と CSV の確認を行う", async () => {
    const rollback = new Error("rollback");
    await expect(
      emptyTestPrisma().$transaction(async (tx) => {
        const company = await tx.company.findFirst();
        const features = { attendanceEnabled: true, payrollEnabled: false };
        if (company) {
          await tx.company.update({ where: { id: company.id }, data: features });
        } else {
          await tx.company.create({
            data: {
              id: newId(),
              name: "架空株式会社",
              foundedOn: new Date("2026-01-01"),
              fiscalYearStartMonth: 1,
              ...features,
            },
          });
        }
        expect(await resolveUserAccess(tx, options.actor)).toEqual({ state: "first_owner" });
        await registerFirstOwner(tx, options.actor, options);
        const access = await resolveUserAccess(tx, options.actor);
        if (access.state !== "registered" || access.user.role !== "owner")
          throw new Error("管理者");
        const actor = { actor: access.user.email, role: access.user.role } as const;
        await saveDirectoryEmployee(tx, null, person, actor);
        const bytes = new TextEncoder().encode("名前,入社日\n架空 二郎,2027/1/1");
        expect((await previewEmployeeCsv(tx, bytes, actor)).rows[0]).toMatchObject({ errors: [] });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("利用者を作って結び、打刻して締める", () =>
    withDirectory(async (tx) => {
      const email = newId() + "@example.com";
      const employeeId = await saveDirectoryEmployee(tx, null, { ...person, email }, options);
      const actor = await tx.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
      expect(actor).toMatchObject({ employeeId, role: "employee" });
      expect(
        await tx.auditLog.findFirstOrThrow({
          where: { action: "employee.create", entityId: employeeId },
        }),
      ).toMatchObject({ after: { email: actor.email, payrollReady: false } });
      const owner = await tx.user.findUniqueOrThrow({ where: { email: options.actor } });
      expect(await tx.employee.findUnique({ where: { id: employeeId } })).toMatchObject({
        payrollReady: false,
        birthDate: null,
      });
      await punch(tx, {
        actor,
        employeeId,
        kind: "clock_in",
        now: new Date("2026-11-30T00:00:00Z"),
      });
      await punch(tx, {
        actor,
        employeeId,
        kind: "clock_out",
        now: new Date("2026-11-30T08:00:00Z"),
      });
      const month = "2026-11";
      const { employees } = await previewAttendanceClosing(tx, { actor: owner, month, employeeId });
      await closeAttendance(tx, { month, employees }, owner);
      expect(await tx.attendanceClosing.count({ where: { employeeId, month } })).toBe(1);
      expect(
        await tx.auditLog.count({ where: { action: "user.invite", entityId: actor.id } }),
      ).toBe(1);
    }));

  it("既存の利用者を結び、同じメールを再利用できない", () =>
    withDirectory(async (tx) => {
      const email = newId().toLowerCase() + "@example.com";
      const user = await tx.user.create({ data: { id: newId(), role: "accountant", email } });
      const employeeId = await saveDirectoryEmployee(tx, null, { ...person, email }, options);
      expect(await tx.user.findUnique({ where: { id: user.id } })).toMatchObject({
        employeeId,
        role: "accountant",
      });
      await expect(saveDirectoryEmployee(tx, null, { ...person, email }, options)).rejects.toThrow(
        "紐づいています",
      );
    }));

  it("同じメールの同時登録は一件だけ成功する", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    const email = newId().toLowerCase() + "@example.com";
    try {
      await db.$transaction(directory);
      const results = await Promise.allSettled(
        [1, 2].map(() => saveDirectoryEmployee(db, null, { ...person, email }, options)),
      );
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const user = await db.user.findUniqueOrThrow({ where: { email } });
      expect(user.employeeId).toBeTruthy();
      expect(
        await db.employee.count({
          where: { name: person.name, payrollReady: false, isActive: true },
        }),
      ).toBe(1);
    } finally {
      const user = await db.user.findUnique({ where: { email } });
      if (user?.employeeId) {
        await db.employee.update({ where: { id: user.employeeId }, data: { isActive: false } });
        await db.user.update({ where: { id: user.id }, data: { isActive: false } });
      }
      await setCompanyFeature(db, "payroll", company.payrollEnabled, options);
      await setCompanyFeature(db, "attendance", company.attendanceEnabled, options);
    }
  });

  it("日本語の区分とスラッシュの日付を確認どおり保存し、内部の区分を拒む", () =>
    withDirectory(async (tx) => {
      const csv = (kind: string) =>
        new TextEncoder().encode(
          `名前,区分,入社日\n架空 一郎,${kind},2027/1/1\n架空 二郎,,2027/01/02`,
        );
      for (const kind of ["officer", "employee"]) {
        const bytes = csv(kind);
        const preview = await previewEmployeeCsv(tx, bytes, options);
        expect(preview.rows[0]?.errors.join()).toContain("区分");
        await expect(importEmployeeCsv(tx, bytes, preview.version, [2], options)).rejects.toThrow(
          "誤り",
        );
      }
      const bytes = csv("役員");
      const preview = await previewEmployeeCsv(tx, bytes, options);
      expect(preview.rows).toMatchObject([
        { kind: "officer", hiredOn: "2027-01-01", errors: [] },
        { kind: "employee", hiredOn: "2027-01-02", errors: [] },
      ]);
      await importEmployeeCsv(tx, bytes, preview.version, [2, 3], options);
      for (const row of preview.rows) {
        expect(
          await tx.employee.findFirstOrThrow({
            where: { name: row.name, hiredOn: new Date(row.hiredOn) },
          }),
        ).toMatchObject({ kind: row.kind });
      }
      await expect(
        saveDirectoryEmployee(tx, null, { ...person, hiredOn: "2027/1/1" }, options),
      ).rejects.toThrow("入社日");
    }));

  it("給与が入でも CSV で未登録者を追加できる", () =>
    withDirectory(async (tx) => {
      await setCompanyFeature(tx, "payroll", true, options);
      const bytes = new TextEncoder().encode("名前,区分,入社日\n架空 三郎,役員,2027/1/1");
      const preview = await previewEmployeeCsv(tx, bytes, options);
      await importEmployeeCsv(tx, bytes, preview.version, [2], options);
      expect(await tx.employee.findFirstOrThrow({ where: { name: "架空 三郎" } })).toMatchObject({
        payrollReady: false,
      });
      await expect(saveDirectoryEmployee(tx, null, person, options)).rejects.toThrow("登録先");
      const email = newId().toLowerCase() + "@example.com";
      await tx.user.create({
        data: { id: newId(), role: "accountant", email, payrollAccess: false },
      });
      await expect(
        importEmployeeCsv(tx, bytes, preview.version, [2], { actor: email, role: "accountant" }),
      ).rejects.toThrow("権限");
    }));

  it("本人の給与明細と変更届は給与の情報を登録してから扱う", () =>
    withDirectory(async (tx) => {
      const email = newId().toLowerCase() + "@example.com";
      const id = await saveDirectoryEmployee(tx, null, { ...person, email }, options);
      for (const read of [
        () => listOwnPayrollDeliveries(tx, id),
        () => loadOwnPayrollDelivery(tx, id, newId()),
        () => ownEmployeeProfile(tx, id, email),
        () => listOwnProfileChanges(tx, id, email),
        () => requestOwnProfileChange(tx, id, { kind: "name", name: "架空 次郎" }, email),
      ]) {
        await expect(read()).rejects.toMatchObject({
          name: "SettingsError",
          message: "給与の情報が未登録です",
        });
      }
      expect(await tx.employeeProfileChangeRequest.count({ where: { employeeId: id } })).toBe(0);
    }));

  it("給与用の勤怠 CSV は同名の未登録者を除いて照合し、保存する", () =>
    withDirectory(async (tx) => {
      const name = "架空 " + newId();
      const missing = await saveDirectoryEmployee(tx, null, { ...person, name }, options);
      const ready = await saveDirectoryEmployee(tx, null, { ...person, name }, options);
      const other = await saveDirectoryEmployee(
        tx,
        null,
        { ...person, name: "架空 " + newId() },
        options,
      );
      await setCompanyFeature(tx, "payroll", true, options);
      await updateEmployee(tx, { ...payroll, name, id: ready }, options);
      const month = "2027-05";
      const template = await attendanceTemplate(tx, month);
      expect(template.split(name)).toHaveLength(2);
      expect(template).not.toContain(
        (await tx.employee.findUniqueOrThrow({ where: { id: other } })).name,
      );
      const bytes = new TextEncoder().encode(
        ATTENDANCE_COLUMNS.join(",") + `\n${name},20,19.5,0.5,0,1.5,0,0,0,160`,
      );
      const preview = await previewAttendance(tx, month, bytes, { choices: {} });
      expect(preview.employees.filter((row) => row.name === name)).toEqual([{ id: ready, name }]);
      expect(preview.rows).toMatchObject([{ employeeId: ready, errors: [] }]);
      await expect(
        saveAttendance(
          tx,
          month,
          bytes,
          { choices: { 0: missing }, confirmed: preview.version },
          options,
        ),
      ).rejects.toThrow();
      await saveAttendance(tx, month, bytes, { choices: {}, confirmed: preview.version }, options);
      expect(
        await tx.attendanceSummary.findMany({
          where: { payMonth: month, employeeId: { in: [ready, missing] } },
        }),
      ).toMatchObject([{ employeeId: ready }]);
    }));

  it("選択外の行の誤りでも全件を拒む", () =>
    withDirectory(async (tx) => {
      const bytes = new TextEncoder().encode(
        "名前,区分,入社日,メール\n架空 一郎,,2026-01-01,one@example.com\n架空 二郎,,2026-02-30,",
      );
      const preview = await previewEmployeeCsv(tx, bytes, options);
      const count = await tx.employee.count();
      await expect(importEmployeeCsv(tx, bytes, preview.version, [2], options)).rejects.toThrow(
        "誤り",
      );
      expect(await tx.employee.count()).toBe(count);
      expect(await tx.user.findUnique({ where: { email: "one@example.com" } })).toBeNull();
    }));

  it("給与の各処理から除き、給与の情報を保存した後の支給に含める", () =>
    withDirectory(async (tx) => {
      const id = await saveDirectoryEmployee(tx, null, person, options);
      await setCompanyFeature(tx, "payroll", true, options);
      const month = "2026-12";
      expect(
        (await loadPayrollDraft(tx, month)).input.items.some((row) => row.employeeId === id),
      ).toBe(false);
      expect(
        (await loadBonusDraft(tx, month)).employees.some((row) => row.employee.id === id),
      ).toBe(false);
      expect((await loadYearEnd(tx, 2026)).rows.some((row) => row.employee.id === id)).toBe(false);
      const filings = await loadPayrollFilings(tx, 2026);
      expect([...filings.review, ...filings.excluded].some((row) => row.employeeId === id)).toBe(
        false,
      );
      expect(
        filings.revisionRows.flatMap((row) => row.candidates).some((row) => row.employeeId === id),
      ).toBe(false);
      expect(filings.appliedById.has(id)).toBe(false);
      const labor = await loadInitialLaborFilings(tx);
      const expected = labor?.yearEnd
        ? await tx.employee.count({
            where: {
              payrollReady: true,
              kind: "employee",
              hiredOn: { lte: new Date(labor.yearEnd) },
            },
          })
        : 0;
      expect(labor?.laborCount).toBe(expected);
      await expect(workerRosterFields(tx, id, options.actor, "view")).rejects.toThrow("労働者");
      await updateEmployee(tx, { ...payroll, id }, options);
      expect(
        await tx.auditLog.findFirstOrThrow({ where: { action: "employee.update", entityId: id } }),
      ).toMatchObject({ before: { payrollReady: false }, after: { payrollReady: true } });
      expect(
        (await loadPayrollDraft(tx, month)).input.items.some((row) => row.employeeId === id),
      ).toBe(true);
    }));

  it("納期の特例の人数には、給与の情報が未登録の人も数える", () =>
    withDirectory(async (tx) => {
      const today = todayInJapan();
      const before = await feePayeeHeadcount(tx, today);
      expect(before).toBeLessThan(9);
      for (let count = before; count < 10; count++)
        await saveDirectoryEmployee(tx, null, { ...person, name: "架空 " + count }, options);
      expect(await feePayeeHeadcount(tx, today)).toBe(10);

      await setCompanyFeature(tx, "payroll", true, options);
      await tx.payrollSettings.upsert({
        where: { id: 1 },
        create: { id: 1, residentTaxSpecialDue: true },
        update: { residentTaxSpecialDue: true },
      });
      expect(await loadResidentTaxYear(tx, 2026)).toMatchObject({
        special: false,
        specialUnavailable: true,
      });
      const draft = await loadPayrollDraft(tx, today.slice(0, 7));
      expect(draft.input.items.length).toBeLessThan(10);
      expect(draft.input.residentTaxSpecialDue).toBe(false);
    }));

  it("雇用保険か時給の登録がある人は、ここでは役員に変えられない", () =>
    withDirectory(async (tx) => {
      for (const wage of [
        { employmentInsured: true },
        { payType: "hourly", unitPay: 1300n, dailyWorkMinutes: 480 },
      ] as const) {
        const id = newId();
        await tx.employee.create({
          data: {
            ...payroll,
            ...wage,
            id,
            taxColumn: "kou",
            birthDate: new Date(payroll.birthDate),
            hiredOn: new Date(person.hiredOn),
          },
        });
        const change = (kind: string) =>
          saveDirectoryEmployee(tx, id, { ...person, name: "架空 次郎", kind }, options);
        await expect(change("officer")).rejects.toThrow("給与の従業員で変更してください");
        await change("employee");
      }
    }));
});
