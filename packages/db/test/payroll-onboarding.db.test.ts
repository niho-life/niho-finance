import { describe, expect, it } from "vitest";
import banks from "zengin-code";
import {
  acceptProfileChange,
  createEmployee,
  employeeFilingSource,
  getOwnOnboarding,
  getYearEndDeclaration,
  importOnboardingRequest,
  loadOnboardingAttachment,
  loadPayrollDraft,
  listOwnProfileChanges,
  listProfileChanges,
  newId,
  requestOwnProfileChange,
  returnProfileChange,
  requestEmployeeOnboarding,
  returnOnboardingRequest,
  revealEmployeePersonalData,
  saveOnboardingAttachment,
  saveOnboardingStep,
  setEmployeeActive,
  updateEmployee,
  withdrawOwnProfileChange,
} from "../src";
import { personalDataCipher } from "../src/crypto";
import { normalizeTransferKana } from "../src/partner-directory";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("入社の本人入力と台帳への取込", () => {
  it("handles return and resubmission, protects personal data, imports prior pay, and updates deadlines without duplicates", async () => {
    const db = testPrisma();
    const previousKeyset = process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
    process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = JSON.stringify({
      active: "test",
      keys: { test: Buffer.alloc(32, 29).toString("base64url") },
    });
    const owner = { actor: "owner@example.com", today: "2026-12-15" as const };
    const staff = { actor: "onboard-fixture@example.com" };
    const payroll = {
      basePay: "310000",
      socialInsured: true,
      insuredFrom: "2026-12-17",
      healthSmr: "300000",
      pensionSmr: "300000",
      employmentInsured: true,
      dependents: 0,
    };
    let employeeId: string | undefined;
    try {
      const existing = await createEmployee(
        db,
        {
          ...payroll,
          name: "架空 入社",
          kind: "employee",
          birthDate: "1991-05-05",
          hiredOn: "2026-12-15",
          leftOn: "2027-02-01",
          commuteAllowance: "0",
          taxColumn: "kou",
          residentTax: "400",
        },
        owner,
      );
      const { id } = await requestEmployeeOnboarding(
        db,
        {
          employeeId: existing.employee.id,
          name: "架空 入社",
          email: staff.actor,
          hiredOn: "2026-12-15",
          workerKind: "employee",
        },
        owner,
      );
      const user = await db.user.findUniqueOrThrow({ where: { email: staff.actor } });
      expect(user.employeeId).toBe(existing.employee.id);
      expect(await getOwnOnboarding(db, "another-user")).toBeNull();
      await expect(
        saveOnboardingStep(
          db,
          "another-user",
          {
            step: 0,
            revision: 0,
            fields: {},
          },
          staff,
        ),
      ).rejects.toThrow(/編集できません/);
      const fields = [
        {
          legalName: "架空 入社",
          kana: "カクウ ニュウシャ",
          birthDate: "1991-05-05",
          postalCode: "100-0001",
          municipality: "架空市",
          street: "架空町1-2-3",
          taxDeclaration: true,
        },
        { dependents: [{ name: "架空 家族", relation: "子", birthDate: "2014-04-15" }] },
        { pensionUnknown: true, employmentUnknown: true },
        {
          commuteRoute: "架空駅から架空駅",
          commuteAllowance: "1200",
          bankName: "架空銀行",
          bankBranch: "架空支店",
          bankNumber: "1234567",
          bankHolder: "カクウ ニュウシャ",
        },
        {
          hasPrevious: true,
          previousName: "架空の勤務先",
          previousPay: "500000",
          previousInsurance: "30000",
          previousTax: "10000",
          previousCertified: true,
          residentTransfer: "continue",
          residentStart: "2027-01",
          residentAmount: "1600",
        },
        { electronicPayslipConsent: true },
      ];
      let revision = 0;
      for (let step = 0; step < 6; step++) {
        const response = await saveOnboardingStep(
          db,
          user.id,
          {
            revision,
            step,
            fields: fields[step],
            submit: step === 5,
          },
          staff,
        );
        revision = response.revision;
      }
      const pre = await db.employeeOnboarding.findUniqueOrThrow({ where: { id } });
      expect(pre.status).toBe("submitted");
      expect(pre.draftEncrypted).not.toContain("架空町");
      await returnOnboardingRequest(
        db,
        { id, step: 4, revision, reason: "前職の票を確かめてください" },
        owner,
      );
      const returned = await getOwnOnboarding(db, user.id);
      expect(returned).toMatchObject({
        status: "returned",
        step: 4,
        feedback: "前職の票を確かめてください",
      });
      await saveOnboardingAttachment(db, user.id, "previous", Buffer.from("%PDF-fictional"), staff);
      const step = await saveOnboardingStep(
        db,
        user.id,
        { revision: returned!.revision, step: 4, fields: fields[4] },
        staff,
      );
      const submitted = await saveOnboardingStep(
        db,
        user.id,
        { revision: step.revision, step: 5, fields: fields[5], submit: true },
        staff,
      );
      expect(await loadOnboardingAttachment(db, id, "previous", owner)).toMatchObject({
        mediaType: "application/pdf",
      });
      await expect(
        importOnboardingRequest(
          db,
          {
            id,
            revision: submitted.revision,
            payroll: { ...payroll, commuteDaily: true, commuteAllowance: undefined },
            defaultSegmentId: null,
          },
          owner,
        ),
      ).rejects.toThrow("通勤手当の日額を入力してください");
      employeeId = (
        await importOnboardingRequest(
          db,
          {
            id,
            revision: submitted.revision,
            payroll,
            defaultSegmentId: null,
          },
          owner,
        )
      ).employeeId;
      expect((await db.employeeOnboarding.findUniqueOrThrow({ where: { id } })).status).toBe(
        "imported",
      );
      expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).employeeId).toBe(
        employeeId,
      );
      expect(employeeId).toBe(existing.employee.id);
      expect((await db.employee.findUniqueOrThrow({ where: { id: employeeId } })).leftOn).toEqual(
        new Date("2027-02-01"),
      );
      const draftTax = async (month: string) =>
        (await loadPayrollDraft(db, month)).input.items.find(
          (item) => item.employeeId === employeeId,
        )?.residentTax;
      expect(await draftTax("2026-12")).toBe(400n);
      expect(await draftTax("2027-01")).toBe(1600n);
      const profile = await db.employeeProfile.findUniqueOrThrow({ where: { employeeId } });
      expect(profile.bankMasked).toBe("架空銀行 架空支店 普通 ••••4567");
      expect(profile.bankEncrypted).not.toContain("1234567");
      expect(profile.electronicConsentAt).toBeInstanceOf(Date);
      expect(await revealEmployeePersonalData(db, employeeId, "bank", owner)).toContain("1234567");
      const directoryBank = Object.values(banks).find(
        (row) => Object.keys(row.branches).length > 0,
      );
      if (!directoryBank) throw new Error("bank directory fixture missing");
      const directoryBranch = Object.values(directoryBank.branches)[0];
      if (!directoryBranch) throw new Error("branch directory fixture missing");
      const addressRequest = await requestOwnProfileChange(
        db,
        employeeId,
        {
          kind: "address",
          postalCode: "1234567",
          municipality: "架空変更市",
          street: "架空通り1-2",
        },
        staff.actor,
      );
      const bankRequest = await requestOwnProfileChange(
        db,
        employeeId,
        {
          kind: "bank",
          bankCode: directoryBank.code,
          branchCode: directoryBranch.code,
          bankType: "ordinary",
          bankNumber: "7654321",
          bankHolder: "カクウ ニュウシャ",
        },
        staff.actor,
      );
      expect(
        (await listProfileChanges(db)).filter((row) => row.employeeId === employeeId),
      ).toHaveLength(2);
      await withdrawOwnProfileChange(db, addressRequest, employeeId, staff.actor);
      await acceptProfileChange(db, bankRequest, owner.actor);
      const profileHistory = await listOwnProfileChanges(db, employeeId, staff.actor);
      expect(profileHistory.map(({ id, status }) => [id, status])).toEqual(
        expect.arrayContaining([
          [addressRequest, "withdrawn"],
          [bankRequest, "accepted"],
        ]),
      );
      const storedProfile = await db.employeeProfile.findUniqueOrThrow({ where: { employeeId } });
      if (!storedProfile.bankEncrypted) throw new Error("bank profile missing");
      expect(storedProfile.bankEncrypted).not.toContain("7654321");
      expect(
        JSON.parse(
          personalDataCipher().decrypt(storedProfile.bankEncrypted, {
            id: employeeId,
            field: "employee_bank_account",
          }),
        ),
      ).toMatchObject({
        bankCode: directoryBank.code,
        branchCode: directoryBranch.code,
        bankHolder: normalizeTransferKana("カクウ ニュウシャ"),
        bankNumber: "7654321",
      });
      expect(() =>
        requestOwnProfileChange(
          db,
          employeeId!,
          {
            kind: "bank",
            bankCode: "0000",
            branchCode: "000",
            bankType: "ordinary",
            bankNumber: "1234567",
            bankHolder: "ｶｸｳ",
          },
          staff.actor,
        ),
      ).toThrow(/公式の一覧/);
      const legacyRequestId = newId();
      await db.employeeProfileChangeRequest.create({
        data: {
          id: legacyRequestId,
          employeeId,
          encrypted: personalDataCipher().encrypt(
            JSON.stringify({
              kind: "bank",
              bankName: directoryBank.name,
              bankBranch: directoryBranch.name,
              bankNumber: "7654321",
              bankHolder: "ｶｸｳ",
            }),
            { id: `change:${legacyRequestId}`, field: "employee_profile" },
          ),
        },
      });
      const legacyRequest = (await listOwnProfileChanges(db, employeeId, staff.actor)).find(
        ({ id: requestId }) => requestId === legacyRequestId,
      );
      if (legacyRequest?.change.kind !== "bank") throw new Error("legacy bank change missing");
      expect(legacyRequest.change.bankType).toBe("ordinary");
      await acceptProfileChange(db, legacyRequestId, owner.actor);
      const returnedRequest = await requestOwnProfileChange(
        db,
        employeeId,
        { kind: "name", name: "架空 入社（変更）" },
        staff.actor,
      );
      await returnProfileChange(db, returnedRequest, "氏名の表記を確かめてください", owner.actor);
      expect(await listOwnProfileChanges(db, employeeId, staff.actor)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: returnedRequest,
            status: "returned",
            reason: "氏名の表記を確かめてください",
          }),
        ]),
      );
      expect(
        await db.notification.findFirst({
          where: {
            recipient: { employeeId },
            kind: "employee_profile_returned",
            resourceId: returnedRequest,
          },
        }),
      ).not.toBeNull();
      expect(
        (await getYearEndDeclaration(db, 2026, employeeId))?.declaration.previousEmployer,
      ).toEqual({
        paid: 500_000n,
        socialInsurance: 30_000n,
        withheld: 10_000n,
      });
      expect(await getOwnOnboarding(db, user.id)).toBeNull();
      const source = await employeeFilingSource(db, employeeId, "social-acquire", owner);
      expect(source.fields).toEqual(
        expect.arrayContaining([
          ["氏名", "架空 入社"],
          ["資格取得日", "2026-12-17"],
          ["入社日", "2026-12-15"],
          ["標準報酬月額（厚生年金）", "300000"],
        ]),
      );
      const calendar = () =>
        db.calendarItem.findMany({
          where: { ruleKey: { startsWith: `payroll.hire.${employeeId}.` } },
          orderBy: { ruleKey: "asc" },
        });
      const first = await calendar();
      expect(first.map((row) => row.dueDate.toISOString().slice(0, 10))).toEqual([
        "2027-01-10",
        "2026-12-22",
      ]);
      const changed = {
        ...payroll,
        insuredFrom: "2027-01-01",
        id: employeeId,
        name: "架空 入社",
        birthDate: "1991-05-05",
        kind: "employee",
        hiredOn: "2026-12-14",
        taxColumn: "kou",
        commuteAllowance: "1200",
        residentTax: "1600",
      };
      await updateEmployee(db, changed, owner);
      await updateEmployee(db, changed, owner);
      const next = await calendar();
      expect(next.map((row) => row.id)).toEqual(first.map((row) => row.id));
      expect(next.map((row) => row.dueDate.toISOString().slice(0, 10))).toEqual([
        "2027-01-10",
        "2027-01-06",
      ]);
      const audit = await db.auditLog.findMany({
        where: { entity: "personal_data", entityId: employeeId },
      });
      expect(audit.map((row) => row.action)).toEqual(
        expect.arrayContaining(["personal_data.view", "personal_data.export"]),
      );
      expect(JSON.stringify(audit)).not.toMatch(/1234567|架空町/);
    } finally {
      if (employeeId) {
        await setEmployeeActive(db, { id: employeeId, isActive: false }, owner);
        await db.calendarItem.updateMany({
          where: { ruleKey: { startsWith: `payroll.hire.${employeeId}.` } },
          data: { completedAt: new Date(), completedBy: owner.actor },
        });
      }
      if (previousKeyset === undefined) delete process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
      else process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = previousKeyset;
    }
  });
});
