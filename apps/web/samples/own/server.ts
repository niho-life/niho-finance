import { defineOwn, defineOwnApi } from "#finance/server";
import { z } from "zod";

const partnerId = z.string().min(1);
const register = defineOwnApi({
  title: "訪問の登録",
  allow: ["partners.get", "own:write"],
  method: "POST",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId, on: z.iso.date(), memo: z.string().trim().min(1).max(500) }),
  run: async ({ call, sql }, input, key) => {
    await call("partners.get", { id: input.partnerId });
    const [visit] = await sql<{ id: string }>`
      INSERT INTO visits (partner_id, visited_on, memo, request_key)
      VALUES (${input.partnerId}, ${input.on}, ${input.memo}, ${key ?? null})
      ON CONFLICT (request_key) DO UPDATE SET request_key=excluded.request_key
      RETURNING id
    `;
    return { id: visit!.id };
  },
});

const list = defineOwnApi({
  title: "訪問の一覧",
  allow: ["own:read"],
  method: "GET",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId: partnerId.optional() }),
  run: async ({ sql }, input) => ({
    items: await sql<{
      id: string;
      partnerId: string;
      on: string;
      memo: string;
      amount: string | null;
    }>`
      SELECT id, partner_id AS "partnerId", visited_on::text AS "on", memo, amount::text FROM visits
      WHERE partner_id = coalesce(${input.partnerId ?? null},partner_id)
      ORDER BY visited_on DESC, id LIMIT 100
    `,
  }),
});

const partners = defineOwnApi({
  title: "取引先の一覧",
  allow: ["partners.list"],
  method: "GET",
  path: "/partners",
  access: "accountant",
  input: z.strictObject({}),
  run: async ({ call }) => {
    const result = await call("partners.list", {});
    return result.items.map(({ name, id }) => ({ name, id }));
  },
});
export default defineOwn({
  tables: {
    visits: {
      title: "訪問の記録",
      columns: {
        id: { type: "uuid", default: "uuid" },
        partner_id: { type: "text" },
        visited_on: { type: "date" },
        memo: { type: "text" },
        change_id: { type: "text", null: true },
        request_key: { type: "text", null: true },
        amount: { type: "bigint", null: true },
      },
      key: ["id"],
      unique: [["change_id"], ["request_key"]],
      index: [["partner_id", "visited_on", "id"]],
    },
  },
  api: [register, list, partners],
  items: {
    partner: [
      { key: "area", label: "担当地域", type: "select", options: ["東", "西"] },
      { key: "visitedOn", label: "前回の訪問日", type: "date" },
    ],
  },
  pages: [{ path: "/visits", title: "訪問の記録", access: "accountant", nav: true }],
  cards: [{ on: "partner", title: "訪問の記録", access: "accountant" }],
  changes: {
    "invoice.paid": {
      allow: ["invoices.get", "own:write"],
      run: async ({ call, sql, today }, change) => {
        const invoice = await call("invoices.get", { id: change.entityId });
        await sql`INSERT INTO visits (partner_id, visited_on, memo, amount, change_id)
 VALUES (${invoice.partnerId},${today()},'完済後の訪問予定',${invoice.total},${change.id})
 ON CONFLICT (change_id) DO NOTHING`;
      },
    },
  },
});
