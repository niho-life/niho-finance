import { defineOwn, defineOwnApi } from "#finance/server";
import { z } from "zod";

const employeeId = z.string().min(1);
const register = defineOwnApi({
  title: "研修の登録",
  allow: ["employees.get", "own:write"],
  method: "POST",
  path: "/trainings",
  access: "accountant",
  input: z.strictObject({
    employeeId,
    on: z.iso.date(),
    name: z.string().trim().min(1).max(500),
    expiresOn: z.iso.date(),
  }),
  run: async ({ call, sql }, input, key) => {
    await call("employees.get", { id: input.employeeId });
    const [training] = await sql<{ id: string }>`
      INSERT INTO trainings (employee_id, trained_on, name, expires_on, request_key)
      VALUES (${input.employeeId}, ${input.on}, ${input.name}, ${input.expiresOn}, ${key})
      ON CONFLICT (request_key) DO UPDATE SET request_key=excluded.request_key
      RETURNING id
    `;
    return { id: training!.id };
  },
});

const list = defineOwnApi({
  title: "研修の一覧",
  allow: ["own:read"],
  method: "GET",
  path: "/trainings",
  access: "accountant",
  input: z.strictObject({ employeeId }),
  run: async ({ sql }, input) => ({
    items: await sql<{ id: string; on: string; name: string; expiresOn: string }>`
      SELECT id, trained_on::text AS "on", name, expires_on::text AS "expiresOn" FROM trainings
      WHERE employee_id = ${input.employeeId}
      ORDER BY trained_on DESC, id LIMIT 100
    `,
  }),
});

const closings = defineOwnApi({
  title: "勤怠の締め履歴",
  allow: ["own:read"],
  method: "GET",
  path: "/closings",
  access: "accountant",
  input: z.strictObject({}),
  run: async ({ sql }) => ({
    items: await sql<{ month: string }>`
      SELECT month FROM closings ORDER BY month DESC, change_id LIMIT 100
    `,
  }),
});

export default defineOwn({
  tables: {
    trainings: {
      title: "研修",
      columns: {
        id: { type: "uuid", default: "uuid" },
        employee_id: { type: "text" },
        trained_on: { type: "date" },
        name: { type: "text" },
        expires_on: { type: "date" },
        request_key: { type: "text" },
      },
      key: ["id"],
      unique: [["request_key"]],
      index: [["employee_id", "trained_on", "id"]],
    },
    closings: {
      title: "勤怠の締め履歴",
      columns: { change_id: { type: "text" }, month: { type: "text" } },
      key: ["change_id"],
    },
  },
  api: [register, list, closings],
  pages: [{ path: "/closings", title: "勤怠の締め履歴", access: "accountant", nav: true }],
  changes: {
    "attendance.closed": {
      allow: ["own:write"],
      run: async ({ sql }, change) => {
        await sql`INSERT INTO closings (change_id, month) VALUES (${change.id}, ${change.entityId})
          ON CONFLICT (change_id) DO NOTHING`;
      },
    },
  },
});
