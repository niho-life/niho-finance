import { mocks } from "./support/attendance-export-mocks";
import { expect, it } from "vitest";
import { GET } from "@/app/(app)/attendance/export/route";
it("CSVは閲覧者を拒み、式を無害化して出力を監査する", async () => {
  const request = new Request("https://example.com/attendance/export?month=2026-11&kind=summary");
  mocks.auth.mockReturnValueOnce(new Response(null, { status: 403 }));
  expect((await GET(request)).status).toBe(403);
  expect(mocks.audit).not.toHaveBeenCalled();

  const bytes = new Uint8Array(await (await GET(request)).arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
  expect(new TextDecoder().decode(bytes)).toContain('"\'=1+1"');
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ kind: "attendance-summary", format: "csv" }),
    { actor: "owner@example.com" },
  );
});
it("日別に区分と理由を出す", async () => {
  const response = await GET(
    new Request("https://example.com/attendance/export?month=2026-11&kind=days"),
  );
  expect(await response.text()).toContain('"\'=1+1",2026-11-02,労働日,欠勤');
});
