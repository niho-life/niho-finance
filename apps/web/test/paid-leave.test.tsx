import { it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GET } from "@/app/(app)/leave/export/route";
import { RegisterPdf, registerRows } from "@/app/(app)/leave/export/register";
import { leaveBalance, leaveExpiry } from "@niho-finance/payroll";
import type { Person } from "@/app/(app)/leave/data";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  audit: vi.fn(),
  feature: vi.fn(),
  load: vi.fn(),
}));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: mocks.auth,
  selfServiceIdentity: () => ({ email: "owner@example.com" }),
}));
vi.mock("@niho-finance/db", () => ({
  getPrismaClient: () => ({}),
  getCompanyFeatures: mocks.feature,
  recordExport: mocks.audit,
  loadPaidLeave: mocks.load,
  todayInJapan: () => "2026-12-31",
}));
const person: Pick<Person, "name" | "grants" | "history"> = {
  name: " =1+1",
  ...leaveBalance(
    (["2025-04-01", "2026-04-01"] as const).map((baseOn) => ({
      id: baseOn,
      dayMinutes: null,
      baseOn,
      expiresOn: leaveExpiry(baseOn),
      days: 10,
      source: "manual" as const,
      statutoryDays: 10,
      openingUsed: 0,
      memo: null,
      advance: false,
    })),
    [
      { date: "2026-06-01", days: 0.5 },
      { date: "2026-06-02", days: 1 },
    ],
    "2026-12-31",
  ),
};
it("管理簿の権限と機能、BOM、式の無害化、監査", async () => {
  const request = new Request("https://example.com/leave/export?year=2026&format=csv");
  mocks.auth.mockReturnValueOnce(new Response(null, { status: 403 }));
  expect((await GET(request)).status).toBe(403);
  mocks.feature.mockReturnValueOnce({ paidLeave: false });
  expect((await GET(request)).status).toBe(404);
  expect(mocks.load).not.toHaveBeenCalled();
  mocks.feature.mockReturnValueOnce({ paidLeave: true });
  mocks.load.mockReturnValue({
    today: "2026-12-15",
    rows: [{ ...person, history: [...person.history, { date: "2026-12-30", days: 1 }] }],
  });
  const bytes = new Uint8Array(await (await GET(request)).arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
  expect(new TextDecoder().decode(bytes)).toContain(
    '"\'=1+1",2025-04-01・2026-04-01,1.5,2026-06-01（半日）、2026-06-02',
  );
  expect(new TextDecoder().decode(bytes)).not.toContain("2026-12-30");
  expect(mocks.audit).toHaveBeenCalledOnce();
});
it("管理簿の PDF に基準日と取得日を載せる", () => {
  const rows = registerRows([person], 2026);
  const markup = renderToStaticMarkup(<RegisterPdf company="架空商事" rows={rows} year={2026} />);
  expect(markup).toContain("2025-04-01・2026-04-01");
  expect(markup).toContain("2026-06-01（半日）");
});
