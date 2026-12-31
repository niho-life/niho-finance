import type * as Db from "@niho-finance/db";
import { expect, it, vi } from "vitest";
import { GET } from "../app/me/expenses/readings/route";

const load = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  getPrismaClient: () => ({}),
  loadExpenseReadings: load,
}));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: () => null,
  selfServiceIdentity: () => ({ id: "person", role: "employee" }),
}));

it("returns the same empty result for inaccessible and absent IDs and rejects oversized batches", async () => {
  for (const id of ["other", "company", "absent"]) {
    const response = await GET(new Request("https://example.test/me/expenses/readings?ids=" + id));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ documents: [] });
  }
  const response = await GET(
    new Request("https://example.test/me/expenses/readings?ids=" + Array(21).fill("id").join(",")),
  );
  expect(response.status).toBe(400);
  expect(load).toHaveBeenCalledTimes(3);
});
