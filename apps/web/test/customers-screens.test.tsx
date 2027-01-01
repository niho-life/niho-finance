// Requires features: customers
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Planned } from "@/app/customers/planned";
import { StageSettings } from "@/app/customers/stages/settings";

vi.mock("@/app/customers/actions", () => ({ stageSettingsAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const context = {
  today: "2027-01-02",
  handlers: [{ id: "a" }, { id: "b" }],
  states: { open: "進行中", won: "受注" },
} as never;
const nothing = { overdue: [], today: [], withinWeek: [], later: [], withoutTasks: [] };

it("予定が無いときは状態を出し、担当で絞っていれば全員へ広げられる", () => {
  const render = (assigneeId: string) =>
    renderToStaticMarkup(
      <Planned
        context={context}
        groups={nothing}
        limit={50}
        assigneeId={assigneeId}
        more={false}
      />,
    );
  expect(render("a")).toContain("予定はありません");
  expect(render("a")).toContain('href="/customers?assigneeId="');
  expect(render("")).not.toContain("全員の予定を見る");
});

it("フェーズの名前は、変えるまで保存できない", () => {
  const html = renderToStaticMarkup(
    <StageSettings
      context={context}
      stages={[{ id: "s", kind: "open", name: "面談", isActive: true }] as never}
    />,
  );
  expect(html).toContain("進行中</label>");
  expect(html.match(/<button[^>]*type="submit"[^>]*>/gu)).toHaveLength(2);
  for (const button of html.match(/<button[^>]*type="submit"[^>]*>/gu)!)
    expect(button).toContain("disabled");
});
