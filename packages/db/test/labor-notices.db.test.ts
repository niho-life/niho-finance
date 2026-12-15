import { describe, expect, it, vi } from "vitest";
import {
  activeLaborNoticeIds,
  createEmployee,
  issueLaborNotice,
  listLaborNotices,
  loadLaborNotice,
  setOwnLaborNoticeConsent,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("労働条件通知書", () => {
  it("preserves previous versions, limits electronic notices to the recipient, and sets the renewal deadline", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "test",
        keys: { test: Buffer.alloc(32, 27).toString("base64url") },
      }),
    );
    const db = testPrisma();
    const actor = "notice-owner@example.com";
    try {
      const { employee } = await createEmployee(
        db,
        {
          name: "架空 契約",
          kind: "employee",
          birthDate: "1990-03-01",
          hiredOn: "2022-04-01",
          basePay: "240000",
          commuteAllowance: "0",
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          dependents: "0",
          residentTax: "0",
        },
        { actor, today: "2026-12-01" },
      );
      const user = await db.user.create({
        data: {
          id: "test-labor-notice-user",
          name: "架空 契約",
          email: "labor-notice@example.com",
          role: "employee",
          employeeId: employee.id,
        },
      });
      const form = {
        currentVersion: 0,
        kind: "fixed",
        startsOn: "2026-04-01",
        endsOn: "2027-03-31",
        serviceFrom: "2022-04-01",
        renewal: "勤務状況により更新する場合がある",
        renewalLimit: "なし",
        workplace: "架空の事業所",
        workplaceScope: "事業所内",
        duties: "事務",
        dutiesScope: "事務業務",
        workingTime: "9時から18時。休憩1時間",
        holidays: "土日",
        wages: "月額24万円",
        payCycle: "末日締め 翌月25日振込",
        payRaise: "年1回査定",
        separation: "就業規則による",
        signature: false,
      };
      const first = await issueLaborNotice(db, employee.id, form, actor);
      expect(await listLaborNotices(db, employee.id, true)).toEqual([]);
      expect(await loadLaborNotice(db, employee.id, first.id, actor, "export", true)).toBeNull();
      await setOwnLaborNoticeConsent(db, user.id, true, user.email);
      const renewal = {
        ...form,
        currentVersion: 1,
        startsOn: "2027-04-01",
        endsOn: "2028-03-31",
        wages: "月額25万円",
      };
      await expect(issueLaborNotice(db, employee.id, renewal, actor)).rejects.toThrow(/無期転換/);
      const second = await issueLaborNotice(
        db,
        employee.id,
        { ...renewal, conversion: "期間以外は同じ条件" },
        actor,
      );
      expect(await listLaborNotices(db, employee.id, true)).toMatchObject([
        { id: second.id, version: 2 },
      ]);
      expect(await loadLaborNotice(db, employee.id, first.id, actor, "export")).toMatchObject({
        terms: { wages: "月額24万円" },
      });
      expect(await activeLaborNoticeIds(db, user.id, [first.id, second.id])).toEqual([second.id]);
      expect(await activeLaborNoticeIds(db, "another-user", [second.id])).toEqual([]);
      expect(
        await db.notification.count({
          where: { recipientId: user.id, kind: "labor_notice_issued" },
        }),
      ).toBe(1);
      const deadlines = await db.calendarItem.findMany({
        where: { ruleKey: { startsWith: `payroll.contract.${employee.id}.` } },
      });
      expect(deadlines.map(({ dueDate }) => dueDate.toISOString().slice(0, 10))).toEqual([
        "2028-03-01",
      ]);
      expect(deadlines[0]?.title).toBe("契約の更新（架空 契約）");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
