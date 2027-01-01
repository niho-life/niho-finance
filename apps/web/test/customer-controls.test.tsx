// @vitest-environment jsdom
// Requires features: customers
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CustomerHeader } from "@/app/customers/header";
import { ProfitLink } from "@/app/customers/profit-link";
import { RecordForm, EditRecord } from "@/app/customers/[id]/record";
import { History } from "@/app/customers/[id]/history";
import { DealEditor, StageSelect } from "@/app/customers/deal-editor";
import { TaskControls } from "@/app/customers/task";
import { ToastProvider } from "@/components/ui/toast";
import type { Context, Stage } from "@/app/customers/data";
import type { ComponentProps } from "react";

const actions = vi.hoisted(() => ({
  recordAction: vi.fn(),
  completeTaskAction: vi.fn(),
  reopenTaskAction: vi.fn(),
  changeStageAction: vi.fn(),
  searchCustomersAction: vi.fn(),
  dealAction: vi.fn(),
}));
vi.mock("@/app/customers/actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const context: Context = {
  profit: null,
  tabs: [],
  userId: "me",
  owner: false,
  today: "2027-01-02",
  handlers: [{ id: "me", name: "架空" }],
  records: {
    phone: "電話",
    message: "メール・チャット",
    visit: "訪問",
    meeting: "来社・面談",
    memo: "メモ",
  },
  kinds: { company: "会社", person: "個人" },
  reasons: {
    price: "価格",
    competitor: "他社に決定",
    timing: "時期が合わない",
    unreachable: "連絡が取れない",
    other: "その他",
  },
  states: { open: "進行中", hold: "保留", won: "受注", lost: "失注" },
};
const stages: Stage[] = [
  { id: "open", kind: "open", name: "面談", isActive: true, position: 0 },
  { id: "hold", kind: "hold", name: "保留", isActive: true, position: 1 },
  { id: "lost", kind: "lost", name: "失注", isActive: true, position: 2 },
];
const deal = { id: "deal", stageId: "open", revision: 2, stage: stages[0]!, title: "相談" };
const customer = { id: "c", contacts: [], deals: [deal] };
const task = {
  id: "task",
  content: "連絡",
  customerId: "c",
  dealId: deal.id,
  dueOn: new Date("2027-01-02"),
  revision: 1,
  assignee: { id: "me", name: "架空", email: "a@example.invalid" },
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function interact(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}
function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  expect(button, label).toBeDefined();
  button!.click();
}
function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
it("失敗時は内容を残し、成功時は二重送信を防いで入力を消す", async () => {
  const saved = vi.fn();
  actions.recordAction
    .mockResolvedValueOnce({ ok: false, error: "保存できません", fieldErrors: {} })
    .mockResolvedValueOnce({ ok: true, data: null });
  act(() =>
    root.render(
      <RecordForm
        customer={customer}
        context={context}
        stages={stages}
        selected="deal"
        select={vi.fn()}
        onSaved={saved}
      />,
    ),
  );
  const text = host.querySelector("textarea")!;
  text.value = "架空の記録";
  await interact(() => click("対応を記録"));
  expect(text.value).toBe("架空の記録");
  expect(host.textContent).toContain("保存できません");
  act(() => {
    click("明日");
    choose(host.querySelector('select[name="stageId"]')!, "lost");
  });
  await interact(() => {
    click("対応を記録");
    click("対応を記録");
  });
  expect(actions.recordAction).toHaveBeenCalledTimes(2);
  const form = actions.recordAction.mock.calls[1]![0] as FormData;
  expect(form.get("dueOn")).toBe("2027-01-03");
  expect(form.get("closedOn")).toBe(context.today);
  expect(form.get("stageId")).toBe("lost");
  expect(saved).toHaveBeenCalledOnce();
  expect(text.value).toBe("");
});
it("選ぶ物の無い欄は出さず、対応履歴の絞り込みは外せる", async () => {
  act(() =>
    root.render(
      <RecordForm
        customer={{ ...customer, deals: [] }}
        context={context}
        stages={stages}
        selected=""
        select={vi.fn()}
        onSaved={vi.fn()}
      />,
    ),
  );
  for (const name of ["contactId", "dealId", "stageId", "dueOn"])
    expect(host.querySelector(`[name="${name}"]`), name).toBeNull();
  const showAll = vi.fn();
  const history = { rows: [], nextCursor: null };
  const view = (only?: { id: string; title: string }) => (
    <History
      history={history}
      kind="all"
      filter={vi.fn()}
      context={context}
      customer={customer as unknown as ComponentProps<typeof History>["customer"]}
      only={only}
      showAll={showAll}
    />
  );
  act(() => root.render(view()));
  expect(host.querySelector('button[aria-label$="絞り込みを外す"]')).toBeNull();
  act(() => root.render(view(deal)));
  await interact(() =>
    host.querySelector<HTMLButtonElement>('button[aria-label="相談の絞り込みを外す"]')!.click(),
  );
  expect(showAll).toHaveBeenCalledOnce();
});
it("顧客が一覧に収まらないときだけ、検索して選ぶ", async () => {
  actions.searchCustomersAction.mockResolvedValue({
    ok: true,
    data: { rows: [{ id: "x", name: "架空顧客" }], more: false },
  });
  const editor = (more: boolean) => (
    <DealEditor
      key={String(more)}
      context={context}
      stages={stages}
      customers={{ rows: [], more }}
    />
  );
  act(() => root.render(editor(false)));
  act(() => click("案件を追加"));
  expect(host.querySelector('input[type="search"]')).toBeNull();
  act(() => root.render(editor(true)));
  act(() => click("案件を追加"));
  vi.useFakeTimers();
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "架空");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() => vi.advanceTimersByTimeAsync(300));
  vi.useRealTimers();
  expect(actions.searchCustomersAction).toHaveBeenCalledExactlyOnceWith("架空");
  expect(host.querySelector('select[name="customerId"]')!.textContent).toContain("架空顧客");
});
it("予定から開くと内容にフォーカスし、完了を選ぶ", () => {
  act(() =>
    root.render(
      <RecordForm
        customer={customer}
        context={context}
        stages={stages}
        selected="deal"
        task={task}
        select={vi.fn()}
        onSaved={vi.fn()}
      />,
    ),
  );
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  expect(host.querySelector<HTMLInputElement>('input[name="completeTask"]')?.checked).toBe(true);
});
it("日時を開いても触らなければ元の時刻を送る", async () => {
  const record = {
    id: "r",
    revision: 2,
    kind: "phone",
    content: "架空",
    occurredAt: new Date("2026-12-31T05:06:07.123Z"),
  } as ComponentProps<typeof EditRecord>["record"];
  actions.recordAction.mockResolvedValue({ ok: true, data: null });
  act(() => root.render(<EditRecord customer={customer} record={record} context={context} />));
  act(() => click("編集"));
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="日時を変える"]')!.click());
  await interact(() => click("保存"));
  const form = actions.recordAction.mock.calls[0]![0] as FormData;
  expect(form.get("originalAt")).toBe(record.occurredAt.toISOString());
  expect(form.has("occurredAt")).toBe(false);
});
it("完了後に次の予定と元に戻すを同じ通知に出す", async () => {
  actions.completeTaskAction.mockResolvedValue({ ok: true, data: { revision: 2, hasNext: false } });
  actions.reopenTaskAction.mockResolvedValue({ ok: true, data: null });
  act(() =>
    root.render(
      <ToastProvider>
        <TaskControls task={task} addNext={vi.fn()} />
      </ToastProvider>,
    ),
  );
  await interact(() => click("完了"));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("次の予定を追加");
  await interact(() => click("元に戻す"));
  expect((actions.reopenTaskAction.mock.calls[0]![0] as FormData).get("expectedRevision")).toBe(
    "2",
  );
});
it("保留は直接保存し、失注は理由と日付を受け取ってから保存する", async () => {
  actions.changeStageAction.mockResolvedValue({ ok: true, data: null });
  act(() => root.render(<StageSelect context={context} stages={stages} deal={deal} />));
  const select = host.querySelector("select")!;
  await interact(() => choose(select, "hold"));
  expect((actions.changeStageAction.mock.calls[0]![0] as FormData).get("stageId")).toBe("hold");
  act(() => choose(select, "lost"));
  expect(actions.changeStageAction).toHaveBeenCalledTimes(1);
  act(() => choose(host.querySelector('select[name="lossReason"]')!, "price"));
  await interact(() => click("保存"));
  const form = actions.changeStageAction.mock.calls[1]![0] as FormData;
  expect(form.get("closedOn")).toBe(context.today);
  expect(form.get("lossReason")).toBe("price");
});

it("粗利タブと収支へのリンクを一緒に出し分ける", () => {
  for (const profit of [null, { tab: "/customers/profit", prefix: "/customers/deals/" }]) {
    const ctx: Context = {
      ...context,
      profit,
      tabs: profit ? [{ key: "profit", label: "粗利", href: profit.tab }] : [],
    };
    act(() =>
      root.render(
        <>
          <CustomerHeader current="deals" context={ctx} actions={<span />} />
          <ProfitLink id="a" context={ctx} />
        </>,
      ),
    );
    expect(host.querySelector('a[href="/customers/profit"]')?.textContent).toBe(
      profit ? "粗利" : undefined,
    );
    expect(host.querySelector('a[href="/customers/deals/a"]')?.textContent).toBe(
      profit ? "収支" : undefined,
    );
  }
});
