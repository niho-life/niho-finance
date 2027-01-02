// Requires features: customers deal-profit hours invoicing
import { describe, expect, it } from "vitest";
import {
  saveDealFee,
  removeDealFee,
  getDealFee,
  saveDealFeeResult,
  deleteDealFeeResult,
  receiveDealFeeResults,
  confirmDealFeeResult,
  createDealFeeInvoice,
  discardInvoiceDraft,
  linkCustomerPartner,
  setCompanyFeature,
  createUser,
  newId,
  saveDealPlan,
  deleteDeal,
  eraseCustomer,
  previewCustomerErase,
  restoreDeal,
  type Tx,
} from "../src";
import { collectActions } from "../src/action-center";
import { dealProfit } from "../src/features/deal-profit";
import { dealFixture, owner } from "./support/deals";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const rollback = new Error("rollback");
const settings = { rate: "3", baseName: "手数料", startOn: "2026-01-01", endOn: "2026-01-31" };
const first = {
  externalId: "case-1",
  occurredOn: "2026-01-10",
  baseAmount: 1560000,
  label: "購入 No.1",
};
const second = { ...first, externalId: "case-2", occurredOn: "2026-01-20" };
const integration = { actor: "integration:example", today: "2026-02-01" as const };
const version = (row: { id: string; revision: number }) => ({
  id: row.id,
  expectedRevision: row.revision,
});
async function setup(tx: Tx) {
  const { deal, user, recurring } = await dealFixture(tx);
  const id = deal.id;
  const fee = await saveDealFee(tx, id, settings, owner);
  const send = (results: unknown[], from = "2025-12-01") =>
    receiveDealFeeResults(tx, id, { from, results }, integration);
  const read = async () => (await getDealFee(tx, id))!;
  const link = () => linkCustomerPartner(tx, id, recurring.partnerId, owner);
  return { tx, deal, id, user, fee, send, read, link };
}
function fixture(run: (data: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  return expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(await setup(tx));
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("成果報酬", () => {
  it("全部を照合し、再送では最終連携だけを更新する", () =>
    fixture(async ({ tx, id, send, read }) => {
      const manual = await saveDealFeeResult(
        tx,
        id,
        { occurredOn: first.occurredOn, baseAmount: 1000 },
        owner,
      );
      expect(await send([first, second])).toMatchObject({ added: 2, invoiceId: null });
      const before = await read();
      expect(before.invoiceDisabledReason).toContain("取引先");
      const audit = () => tx.auditLog.count({ where: { entity: "deal_fee_result" } });
      const count = await audit();
      expect(await send([first, second])).toMatchObject({ unchanged: 2, invoiceId: null });
      const after = await read();
      expect(after.results).toEqual(before.results);
      expect(after.receivedAt!.getTime()).toBeGreaterThan(before.receivedAt!.getTime());
      expect(await audit()).toBe(count);
      const row = after.results.find((r) => r.externalId === first.externalId)!;
      expect(row.createdById).toBeNull();
      const log = await tx.auditLog.findFirstOrThrow({ where: { entityId: row.id } });
      expect(log.actor).toBe(integration.actor);
      expect(JSON.stringify(log.after)).not.toContain(first.label);
      await expect(deleteDealFeeResult(tx, id, version(row), owner)).rejects.toThrow();
      await expect(
        saveDealFeeResult(tx, id, { ...first, ...version(row) }, owner),
      ).rejects.toThrow();
      await expect(send([first, first])).rejects.toThrow();
      expect(
        await send([
          { ...second, baseAmount: 500 },
          { ...first, occurredOn: "2025-12-20" },
        ]),
      ).toMatchObject({ updated: 1, outOfRange: 1, cancelled: 1 });
      expect(await send([first, second])).toMatchObject({ restored: 1, updated: 1 });
      expect(await send([], "2026-01-15")).toMatchObject({ cancelled: 1 });
      expect((await read()).results.find((r) => r.id === manual.id)).toMatchObject({
        revision: 1,
        state: "unbilled",
      });
      expect((await read()).total).toBe(46830n);
      await expect(removeDealFee(tx, id, { expectedRevision: 1 }, owner)).rejects.toThrow();
    }));

  it("取引先をつないだ後に一度だけ下書きを作り、破棄後は手動で作る", () =>
    fixture(async ({ tx, id, send, link, read }) => {
      const manual = await saveDealFeeResult(
        tx,
        id,
        { occurredOn: first.occurredOn, baseAmount: 1000 },
        owner,
      );
      await send([first, second]);
      await link();
      const { invoiceId } = await send([first, second]);
      expect(invoiceId).toBeTruthy();
      const draft = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId! } });
      expect(draft).toMatchObject({
        status: "draft",
        title: "成果報酬（2026年1月分）",
        issueDate: new Date("2026-02-01"),
        revenueDate: new Date("2026-01-20"),
      });
      expect(draft.lines).toHaveLength(2);
      expect(await tx.dealLink.count({ where: { dealId: id, invoiceId } })).toBe(1);
      expect((await read()).unbilledCount).toBe(1);
      expect((await send([first, second])).invoiceId).toBeNull();
      await discardInvoiceDraft(tx, invoiceId!, owner);
      expect((await send([first, second])).invoiceId).toBeNull();
      const next = await createDealFeeInvoice(tx, id, "all", integration);
      expect(next).not.toBe(invoiceId);
      expect((await read()).results.every((r) => r.invoiceId === next)).toBe(true);
      await expect(createDealFeeInvoice(tx, id, [manual.id], owner)).rejects.toThrow();
      const billed = (await read()).results.find((r) => r.id === manual.id)!;
      await expect(
        saveDealFeeResult(
          tx,
          id,
          { ...version(billed), occurredOn: first.occurredOn, baseAmount: 2000 },
          owner,
        ),
      ).rejects.toThrow();
    }));

  it("料率変更と取消を確認し、請求時の額を更新する", () =>
    fixture(async ({ tx, id, send, link, read }) => {
      await link();
      const { invoiceId } = await send([first]);
      await saveDealFee(tx, id, { ...settings, rate: "2", expectedRevision: 1 }, owner);
      const changed = (await read()).results[0]!;
      expect(changed).toMatchObject({
        reviewReason: "金額が変わりました（¥46,800 → ¥31,200）",
        invoiceId,
        billedAmount: 46800n,
        billedRateBp: 300,
      });
      await confirmDealFeeResult(tx, id, version(changed), owner);
      expect((await read()).results[0]).toMatchObject({
        reviewReason: null,
        billedAmount: 31200n,
        billedRateBp: 200,
      });
      await send([]);
      const cancelled = (await read()).results[0]!;
      expect(cancelled.reviewReason).toBe("成果が取り消されました");
      await confirmDealFeeResult(tx, id, version(cancelled), owner);
      expect((await read()).results[0]).toMatchObject({ reviewReason: null, billedAmount: 0n });
      expect((await send([first])).invoiceId).toBeNull();
    }));

  it("請求が切のときと下書きの検査で断られたときは成果を残す", () =>
    fixture(async ({ tx, id, send, link, read }) => {
      await link();
      await setCompanyFeature(tx, "invoicing", false, owner);
      expect((await send([first])).invoiceId).toBeNull();
      await expect(createDealFeeInvoice(tx, id, "all", owner)).rejects.toThrow();
      await setCompanyFeature(tx, "invoicing", true, owner);
      const many = Array.from({ length: 101 }, (_, i) => ({ ...first, externalId: "item-" + i }));
      expect(await send(many)).toMatchObject({ added: 101, cancelled: 1, invoiceId: null });
      expect((await read()).unbilledCount).toBe(101);
      expect(await tx.dealLink.count({ where: { dealId: id } })).toBe(0);
    }));

  it("売上の税率が無く下書きを作れないときも、受け取った成果を残す", () =>
    fixture(async ({ tx, id, send, link, read }) => {
      await link();
      const rules = (enabled: boolean) =>
        tx.taxRateRule.updateMany({ where: { taxCategoryCode: "sales_10" }, data: { enabled } });
      await rules(false);
      expect(await send([first])).toMatchObject({ added: 1, invoiceId: null });
      expect(await read()).toMatchObject({ unbilledCount: 1 });
      expect((await read()).receivedAt).not.toBeNull();
      await rules(true);
      expect((await send([first])).invoiceId).toBeTruthy();
    }));

  it("要対応は権限のある人に案件ごとに各一行を出す", () =>
    fixture(async ({ tx, id, user, send, link }) => {
      const other = await createUser(
        tx,
        { email: newId() + "@example.invalid", role: "accountant", customerAccess: false },
        owner,
      );
      await expect(saveDealFee(tx, id, settings, { actor: other.email })).rejects.toThrow();
      await link();
      await send([first, second]);
      await send([]);
      for (let i = 0; i < 2; i++)
        await saveDealFeeResult(tx, id, { occurredOn: first.occurredOn, baseAmount: 500 }, owner);
      await tx.dealFee.update({
        where: { dealId: id },
        data: { receivedAt: new Date("2026-01-28T00:00:00Z") },
      });
      const actions = async (
        customerActorId: string,
        today: "2026-02-07" | "2026-02-08" | "2026-02-11",
      ) =>
        (await collectActions([dealProfit], tx, today, { customerActorId })).items
          .filter((i) => i.href === "/customers/deals/" + id + "#成果報酬")
          .map((i) => i.status);
      expect(await actions(other.id, "2026-02-08")).toEqual([]);
      expect(await actions(user.id, "2026-02-07")).toHaveLength(2);
      expect(await actions(user.id, "2026-02-08")).toEqual(
        expect.arrayContaining([
          "成果報酬の請求待ち",
          "成果報酬の確認",
          "成果の連携が止まっています",
        ]),
      );
      expect(await actions(user.id, "2026-02-11")).toHaveLength(2);
      await saveDealPlan(tx, id, { completedOn: "2026-01-30" }, owner);
      expect(await actions(user.id, "2026-02-08")).toHaveLength(2);
    }));

  it("案件の削除中は受け取りを断り、復元後は同じ成果を使う", () =>
    fixture(async ({ tx, deal, send, read }) => {
      await send([first]);
      const deleted = await deleteDeal(tx, version(deal), owner);
      await expect(send([])).rejects.toThrow();
      expect(await getDealFee(tx, deal.id)).toBeNull();
      await restoreDeal(tx, version(deleted), owner);
      expect((await send([first])).unchanged).toBe(1);
      expect((await read()).results).toHaveLength(1);
    }));

  it("顧客の個人情報を消去すると目印も消し、受け取りと要対応を止める", () =>
    fixture(async ({ tx, id, deal, user, send }) => {
      await send([first]);
      await eraseCustomer(tx, await previewCustomerErase(tx, deal.customerId, owner), owner);
      const rows = await tx.dealFeeResult.findMany({ where: { dealId: id } });
      expect(rows).toMatchObject([{ label: null, baseAmount: 1560000n }]);
      await expect(send([first])).rejects.toThrow();
      const { items } = await collectActions([dealProfit], tx, "2026-02-01", {
        customerActorId: user.id,
      });
      expect(items.filter((i) => i.href?.includes(id))).toEqual([]);
    }));
});
