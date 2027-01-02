// Requires features: contracts
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ContractsPage from "@/app/contracts/page";

const mocks = vi.hoisted(() => ({
  listContracts: vi.fn().mockResolvedValue([]),
  contractChoices: vi.fn().mockResolvedValue({ assignees: [] }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  ...mocks,
}));
vi.mock("@/lib/authz", () => ({
  selfServiceIdentity: () => ({ role: "owner" }),
}));
vi.mock("@/lib/data", () => ({ db: () => ({}) }));

async function render(query: Record<string, string>) {
  return renderToStaticMarkup(
    await ContractsPage({ searchParams: Promise.resolve(query) } as never),
  );
}

it("終了した契約だけがあるときも状態を選べる", async () => {
  const html = await render({});
  expect(html).toContain('name="state"');
  expect(html).toContain('value="ended"');
  expect(html).toContain("表示する契約はありません");
});

it("削除した契約の絞り込みでも削除の指定を保つ", async () => {
  const html = await render({ deleted: "yes", state: "ended" });
  expect(html).toContain('name="deleted" value="yes"');
  expect(html).toContain('value="ended" selected');
  expect(mocks.listContracts).toHaveBeenLastCalledWith(
    {},
    { role: "owner" },
    expect.objectContaining({ deleted: true, state: "ended" }),
    expect.any(String),
  );
});
