import { defineOwn, defineOwnApi } from "#finance/server";
import { z } from "zod";

const partnerId = z.string().min(1);
const register = defineOwnApi({
  method: "POST",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId, on: z.iso.date(), memo: z.string().trim().min(1).max(500) }),
  run: async ({ call, sql }, input) => {
    await call("partners.get", { id: input.partnerId });
    const [visit] = await sql<{ id: string }>`
      INSERT INTO visits (partner_id, visited_on, memo)
      VALUES (${input.partnerId}, ${input.on}, ${input.memo})
      RETURNING id
    `;
    return { id: visit!.id };
  },
});

const list = defineOwnApi({
  method: "GET",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId }),
  run: async ({ sql }, input) => ({
    items: await sql<{ id: string; on: string; memo: string }>`
      SELECT id, visited_on::text AS "on", memo FROM visits
      WHERE partner_id = ${input.partnerId}
      ORDER BY visited_on DESC, id LIMIT 100
    `,
  }),
});

export default defineOwn({ api: [register, list] });
