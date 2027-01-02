// Requires features: customers deal-profit hours invoicing
import { describe, expect, it } from "vitest";
import {
  saveDealFee,
  createIntegration,
  issueIntegrationKey,
  setCompanyFeature,
  saveHourRate,
  previewHourRate,
  type Tx,
} from "@niho-finance/db";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { dealFixture, owner } from "../../db/test/support/deals";
import { runUserOperation } from "../src";
import { testApi } from "./support/api";

const rollback = new Error("rollback");
const order = { orderedOn: "2026-01-05", title: "架空の受注", amount: 10000 };
async function fixture(
  run: (
    data: Awaited<ReturnType<typeof dealFixture>> & { tx: Tx; api: ReturnType<typeof testApi> },
  ) => Promise<void>,
) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        const data = await dealFixture(tx);
        await setCompanyFeature(tx, "externalApi", true, owner);
        const integration = await createIntegration(
          tx,
          {
            name: "架空の連携先",
            scopes: ["deals:read", "deals:write", "hours:read", "hours:write"],
          },
          owner,
        );
        const api = testApi(tx);
        api.useKey(await issueIntegrationKey(tx, integration, owner));
        await run({ ...data, tx, api });
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}
describe.skipIf(!hasTestDatabase)("案件と工数のAPI", () => {
  it("一覧の続きと詳細を読み、原価から工数に由来する金額を除く", () =>
    fixture(async ({ api, tx, deal, user }) => {
      const path = "/deals/" + deal.id;
      await api.call("POST", path + "/orders", { body: order });
      await api.call("POST", path + "/items", {
        body: { kind: "cost", description: "材料", occurredOn: order.orderedOn, amount: 500 },
      });
      const rate = { month: "2026-01", amount: "3200" };
      await saveHourRate(tx, rate, owner, await previewHourRate(tx, rate, owner));
      await api.call("PUT", "/hours/days", {
        body: { userId: user.id, date: order.orderedOn, rows: [{ dealId: deal.id, minutes: 90 }] },
      });
      const first = await api.call("GET", "/deals?limit=1");
      expect(first.body.next).toBeTruthy();
      const next = await api.call("GET", "/deals?limit=1&after=" + first.body.next);
      expect(next.body.items[0]?.id).not.toBe(first.body.items[0]?.id);
      const detail = await api.call("GET", path);
      expect(detail.body).toMatchObject({
        order: 10000,
        cost: 500,
        workedMinutes: 90,
        orders: [{ amount: 10000 }],
        items: [{ amount: 500 }],
      });
      expect(JSON.stringify([first.body, next.body, detail.body])).not.toMatch(
        /人件費|時間単価|labour|hourRate|gross|forecast|4800/,
      );
    }));
  it("同じキーの再送は同じ受注を返し、古い版は409", () =>
    fixture(async ({ api, deal }) => {
      const path = "/deals/" + deal.id + "/orders";
      const input = { body: order, once: "same" };
      const created = await api.call("POST", path, input);
      expect(created.status).toBe(201);
      expect((await api.call("POST", path, input)).body).toEqual(created.body);
      const stale = await api.call("PUT", path + "/" + created.body.id, {
        body: { ...order, expectedRevision: 0 },
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe("conflict");
    }));
  it("明細を省いた変更で受注額と納期を保つ", () =>
    fixture(async ({ api, deal }) => {
      const path = "/deals/" + deal.id + "/orders";
      const created = await api.call("POST", path, {
        body: {
          orderedOn: order.orderedOn,
          title: "架空の受注",
          dueOn: "2026-01-08",
          lines: [
            {
              kind: "amount",
              name: "試作",
              unit: "個",
              quantity: "10",
              unitPrice: "100",
              taxCategoryCode: "sales_10",
            },
          ],
        },
      });
      expect(created.body).toMatchObject({ amount: 1000, taxAmount: 100, pricesIncludeTax: false });
      const row = path + "/" + created.body.id;
      const other = await api.call("PUT", row, { body: { ...order, expectedRevision: 1 } });
      expect(other.status).toBe(422);
      const updated = await api.call("PUT", row, {
        body: { ...order, amount: 1000, title: "架空の受注（変更）", expectedRevision: 1 },
      });
      expect(updated.body).toMatchObject({
        lines: [{ name: "試作", quantity: "10", amount: "1000" }],
        dueOn: "2026-01-08",
        amount: 1000,
      });
    }));
  it("付けた記録を読み、外す", () =>
    fixture(async ({ api, deal, recurring }) => {
      const path = "/deals/" + deal.id;
      const link = await api.call("POST", path + "/records", {
        body: { kind: "recurring", id: recurring.id },
      });
      expect(link.status).toBe(201);
      expect((await api.call("GET", path)).body).toMatchObject({
        records: [{ id: recurring.id, linkId: link.body.id }],
      });
      expect(
        (await api.call("POST", path + "/records/" + link.body.id + "/detach", { body: {} }))
          .status,
      ).toBe(200);
      expect((await api.call("GET", path)).body).toMatchObject({ records: [] });
    }));
  it("メールとIDで工数を入れ替え、期間で読む", () =>
    fixture(async ({ api, user, tx }) => {
      const category = await tx.workCategory.findFirstOrThrow();
      const date = order.orderedOn;
      const body = { date, rows: [{ categoryId: category.id, minutes: 60, note: "会議" }] };
      const first = await api.call("PUT", "/hours/days", { body: { email: user.email, ...body } });
      const second = await api.call("PUT", "/hours/days", {
        body: { userId: user.id, ...body, rows: [{ categoryId: category.id, minutes: 30 }] },
      });
      expect(second.body).toMatchObject({ id: first.body.id, minutes: 30, revision: 2 });
      const result = await api.call(
        "GET",
        "/hours?from=" + date + "&to=" + date + "&userId=" + user.id,
      );
      expect(result.body.items).toMatchObject([
        { user: { id: user.id }, minutes: 30, category: { id: category.id } },
      ]);
      expect(JSON.stringify(result.body)).not.toMatch(/人件費|時間単価|labour|hourRate/);
      expect((await api.call("GET", "/hours?from=2026-01-01&to=2026-03-04")).status).toBe(400);
    }));
  it("成果の受け取りは書き込み権限と全件の入力を検査する", () =>
    fixture(async ({ api, tx, deal }) => {
      const path = "/deals/" + deal.id + "/fee-results";
      const readOnly = await createIntegration(
        tx,
        { name: "架空の閲覧先", scopes: ["deals:read"] },
        owner,
      );
      const key = await issueIntegrationKey(tx, readOnly, owner);
      expect((await api.call("PUT", path, { key, body: {} })).body.code).toBe("insufficient_scope");
      await saveDealFee(
        tx,
        deal.id,
        { rate: "3", baseName: "手数料", startOn: "2026-01-01" },
        owner,
      );
      const row = { externalId: "case-1", occurredOn: "2026-01-02", baseAmount: 1000 };
      const send = (results: unknown[]) =>
        api.call("PUT", path, { body: { from: "2026-01-01", results } });
      for (const results of [
        [row, { ...row, externalId: "case-2", baseAmount: 0 }],
        [{ ...row, baseAmount: 1.5 }],
        [{ ...row, name: "余分な項目" }],
        [{ ...row, externalId: "" }],
        Array(1001).fill(row),
      ])
        expect((await send(results)).status).toBe(400);
      for (const results of [
        [row, row],
        [{ ...row, occurredOn: "2025-12-31" }],
        [{ ...row, occurredOn: "2099-01-01" }],
      ])
        expect((await send(results)).status).toBe(422);
      expect(await tx.dealFeeResult.count({ where: { dealId: deal.id } })).toBe(0);
      const request = { once: "fee-results-1", body: { from: "2026-01-01", results: [row] } };
      const first = await api.call("PUT", path, request);
      expect((await api.call("PUT", path, request)).body).toEqual(first.body);
      expect(first.body).toEqual({
        added: 1,
        updated: 0,
        cancelled: 0,
        restored: 0,
        outOfRange: 0,
        unchanged: 0,
        invoiceId: null,
      });
      expect((await send([])).body).toMatchObject({ cancelled: 1 });
    }));
  it("権限と機能を入力より先に確認する", () =>
    fixture(async ({ api, tx }) => {
      const id = await createIntegration(
        tx,
        { name: "架空の閲覧先", scopes: ["partners:read"] },
        owner,
      );
      const key = await issueIntegrationKey(tx, id, owner);
      expect((await api.call("GET", "/deals", { key })).body.code).toBe("insufficient_scope");
      await expect(
        runUserOperation(
          tx,
          { email: owner.actor, role: "accountant", customerAccess: false },
          "deals.list",
          {},
          null,
        ),
      ).rejects.toMatchObject({ code: "insufficient_scope" });
      await setCompanyFeature(tx, "hours", false, owner);
      expect((await api.call("GET", "/hours")).body.code).toBe("feature_disabled");
      await setCompanyFeature(tx, "dealProfit", false, owner);
      expect((await api.call("GET", "/deals")).body.code).toBe("feature_disabled");
    }));
});
