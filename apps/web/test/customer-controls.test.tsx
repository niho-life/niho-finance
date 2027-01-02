// @vitest-environment jsdom
// Requires features: customers
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Compare } from "@/app/customers/merge/compare";
import { EraseDialog, noticeUrl } from "@/app/customers/erase";
import { previewCustomerMerge } from "@niho-finance/db";
import { CustomerImportForm } from "@/app/customers/import/form";
import { importFields, readCustomerImport } from "@niho-finance/db";
import { CustomerHeader } from "@/app/customers/header";
import { ProfitLink } from "@/app/customers/profit-link";
import { RecordForm, EditRecord } from "@/app/customers/[id]/record";
import { History } from "@/app/customers/[id]/history";
import { DealEditor, StageSelect } from "@/app/customers/deal-editor";
import { MonthBoard } from "@/app/customers/deals/month-board";
import type { DealMonthColumn } from "@niho-finance/db";
import { TaskControls } from "@/app/customers/task";
import { ToastProvider } from "@/components/ui/toast";
import type { Context, Stage } from "@/app/customers/data";
import type { ComponentProps } from "react";

const imports = vi.hoisted(() => ({
  previewImportAction: vi.fn(),
  importAction: vi.fn(),
  previewUndoAction: vi.fn(),
  undoAction: vi.fn(),
}));
vi.mock("@/app/customers/import/actions", () => imports);
const actions = vi.hoisted(() => ({
  recordAction: vi.fn(),
  completeTaskAction: vi.fn(),
  reopenTaskAction: vi.fn(),
  changeStageAction: vi.fn(),
  changeDealMonthAction: vi.fn(),
  undoDealMonthAction: vi.fn(),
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
  { id: "open", kind: "open", name: "面談", isActive: true, position: 0, inOutlook: false },
  { id: "hold", kind: "hold", name: "保留", isActive: true, position: 1, inOutlook: false },
  { id: "lost", kind: "lost", name: "失注", isActive: true, position: 2, inOutlook: false },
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
const monthlyCard = {
  id: "d",
  revision: 4,
  title: "架空案件",
  customerId: "c",
  customerName: "取引先",
  erased: false,
  amount: null,
  date: "2027-01-01",
  delivery: false,
  assignee: null,
  stageId: "s",
  stageName: "面談",
  nextTask: null,
} as const;
function renderMonths(desktop: boolean, kind: "open" | "won" = "open", erased = false) {
  vi.stubGlobal("matchMedia", () => ({
    matches: desktop,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const columns: DealMonthColumn[] = [
    ["過ぎている", null],
    ["2027/01", "2027-01"],
    ["2027/02", "2027-02"],
    ["2027/03", "2027-03"],
    ["2027/04", "2027-04"],
    ["2027/05", "2027-05"],
    ["2027/06", "2027-06"],
    ["それより先", null],
    ["時期が未定", ""],
  ].map(([label, month], i) => ({
    label: label!,
    month: month ?? null,
    count: Number(i === 1),
    totalAmount: 0n,
    unknownCount: Number(i === 1),
    stages: [],
    deals: i === 1 ? [{ ...monthlyCard, erased }] : [],
  }));
  act(() =>
    root.render(
      <ToastProvider>
        <MonthBoard context={context} kind={kind} assigneeId="" columns={columns} limit={50} />
      </ToastProvider>,
    ),
  );
}
it("月の選択と元に戻すには変更後の版と元の日付を使い、版違いを表示する", async () => {
  renderMonths(false);
  const select = host.querySelector<HTMLSelectElement>('[aria-label="月を変える"]')!;
  expect(select.options).toHaveLength(7);
  expect(host.querySelector("article")!.draggable).toBe(false);
  expect(host.querySelector(".text-danger")?.textContent).toBe("受注予定日 2027/01/01");
  actions.changeDealMonthAction.mockResolvedValueOnce({
    ok: true,
    data: { revision: 5, expectedOn: "2027-03-31" },
  });
  actions.undoDealMonthAction.mockResolvedValueOnce({ ok: true, data: null });
  await interact(() => choose(select, "2027-03"));
  expect(host.textContent).toContain("受注予定日を 2027/03/31 にしました");
  await interact(() => click("元に戻す"));
  expect(Object.fromEntries(actions.undoDealMonthAction.mock.calls[0]![0] as FormData)).toEqual({
    id: "d",
    expectedRevision: "5",
    expectedOn: "2027-01-01",
  });
  expect(host.textContent).toContain("元に戻しました");
  const conflict = { ok: false, error: "画面を読み込み直してください", fieldErrors: {} };
  actions.changeDealMonthAction.mockResolvedValueOnce(conflict);
  await interact(() => choose(select, ""));
  expect(select.value).toBe("2027-01");
  expect(host.querySelector("article")?.textContent).toContain(conflict.error);
  actions.changeDealMonthAction.mockResolvedValueOnce({
    ok: true,
    data: { revision: 5, expectedOn: null },
  });
  actions.undoDealMonthAction.mockResolvedValueOnce(conflict);
  await interact(() => choose(select, ""));
  expect(host.textContent).toContain("受注予定日を未定にしました");
  await interact(() => click("元に戻す"));
  expect(host.textContent).toContain(conflict.error);
});
it("別の月と未定にだけ落とせる。受注と消去済みは動かせない", async () => {
  renderMonths(true);
  const article = host.querySelector("article")!;
  const columns = host.querySelectorAll("section");
  const drag = (element: Element, type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { setData: vi.fn() } });
    act(() => {
      element.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  expect(article.draggable).toBe(true);
  drag(article, "dragstart");
  for (const i of [0, 1, 7]) {
    expect(drag(columns[i]!, "dragover")).toBe(false);
    drag(columns[i]!, "drop");
  }
  expect(actions.changeDealMonthAction).not.toHaveBeenCalled();
  for (const i of [2, 8]) {
    expect(drag(columns[i]!, "dragover")).toBe(true);
    expect(columns[i]!.classList.contains("border-primary")).toBe(true);
  }
  actions.changeDealMonthAction.mockResolvedValue({
    ok: false,
    error: "保存できません",
    fieldErrors: {},
  });
  await interact(() => {
    drag(columns[8]!, "drop");
  });
  expect((actions.changeDealMonthAction.mock.calls[0]![0] as FormData).get("month")).toBe("");
  expect(columns[1]!.textContent).toContain("保存できません");
  renderMonths(true, "won");
  expect(host.querySelector("select")).toBeNull();
  expect(host.querySelector("article")!.draggable).toBe(false);
  expect(host.querySelector(".text-danger")).toBeNull();
  renderMonths(true, "open", true);
  expect(host.querySelector("select")).toBeNull();
  expect(host.querySelector("article")!.draggable).toBe(false);
  expect(host.textContent).not.toContain("予定なし");
});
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

it("案件タブを保ち、収支へのリンクを出し分ける", () => {
  for (const profit of [null, { prefix: "/customers/deals/" }]) {
    const ctx: Context = {
      ...context,
      profit,
      tabs: [],
    };
    act(() =>
      root.render(
        <>
          <CustomerHeader current="deals" context={ctx} actions={<span />} />
          <ProfitLink id="a" context={ctx} />
        </>,
      ),
    );
    expect(host.querySelector('a[href="/customers/profit"]')).toBeNull();
    expect(host.querySelector('a[aria-current="page"]')?.textContent).toBe("案件");
    expect(host.querySelector('a[href="/customers/deals/a"]')?.textContent).toBe(
      profit ? "収支" : undefined,
    );
  }
});

it("貼り付けで確かめ、絞り込んで取り込み方をまとめて変え、理由の CSV を保存する", async () => {
  const table = [
    ["会社名", "No."],
    ["架空一", "1"],
    ["架空二", "2"],
    ["", "3"],
  ];
  const input = readCustomerImport({ table }, []);
  const rows = input.rows.map((row, i) => ({
    ...row,
    first: row.number,
    relation: i === 2 ? "取り込めない" : "一致",
    canAppend: true,
    clues: ["名前"],
    unused: i === 0 ? ["住所"] : [],
    match: { id: String(i), name: row.customer.name },
  }));
  imports.previewImportAction.mockResolvedValue({
    ok: true,
    data: { ...input, rows, token: "確認" },
  });
  imports.importAction.mockResolvedValue({
    ok: true,
    data: {
      id: "batch",
      added: 2,
      appended: 0,
      skipped: 1,
      skippedRows: [{ number: 4, reason: "顧客の名前がありません" }],
    },
  });
  act(() =>
    root.render(<CustomerImportForm context={context} history={[]} fields={importFields} />),
  );
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => table.map((r) => r.join("\t")).join("\n") },
  });
  await interact(() => {
    host.querySelector("textarea")!.dispatchEvent(paste);
  });
  expect(host.textContent).toContain("取り込まない列: No.");
  expect(host.textContent).toContain("追加 0 件・追記 2 件");
  expect(host.textContent).toContain("使わない値: 住所");
  act(() => click("一致 2"));
  expect(host.textContent).not.toContain("顧客の名前がありません");
  act(() => choose(host.querySelector('select[aria-label="表示中の行をまとめて"]')!, "separate"));
  expect(host.textContent).toContain("追加 2 件・追記 0 件");
  await interact(() => click("顧客を取り込む"));
  expect(imports.importAction).toHaveBeenCalledWith(expect.any(FormData), "確認", {
    2: "separate",
    3: "separate",
  });
  expect(host.textContent).toContain("貼り付けた表 を取り込みました");
  const file = (imports.previewImportAction.mock.calls[0]![0] as FormData).get("file") as File;
  Object.defineProperty(file, "arrayBuffer", {
    value: () =>
      Promise.resolve(
        new TextEncoder().encode(table.map((row) => row.join("\t")).join("\n")).buffer,
      ),
  });
  const createObjectURL = vi.fn(() => "blob:csv");
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await interact(() => click("取り込まなかった行を保存"));
  expect(download).toHaveBeenCalled();
  download.mockRestore();
});
it("表計算のファイルを案内し、取り消す数と残す数を確かめる", async () => {
  imports.previewUndoAction.mockResolvedValue({ ok: true, data: { removed: 2, kept: 5 } });
  imports.undoAction.mockResolvedValue({ ok: true, data: { removed: 2, kept: 5 } });
  act(() =>
    root.render(
      <CustomerImportForm
        context={context}
        fields={importFields}
        history={[
          {
            id: "batch",
            name: "名簿.csv",
            date: "2027/01/02",
            creator: "架空",
            added: 7,
            appended: 0,
            undone: null,
            canUndo: true,
          },
        ]}
      />,
    ),
  );
  const input = host.querySelector("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [new File([], "名簿.xlsx")] });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain("Excel のファイルは読めません");
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  await interact(() => click("取り消す"));
  const dialog = host.querySelector("dialog")!;
  expect(dialog.textContent).toContain("顧客 2 件を削除");
  expect(dialog.textContent).toContain("5 件は残します");
  await interact(() => {
    dialog.querySelectorAll("button")[1]!.click();
  });
  expect(imports.undoAction).toHaveBeenCalledWith("batch");
});

it("食い違う欄で更新の新しい値を初めに選ぶ", async () => {
  const base = {
    name: "架空商事",
    kind: "company",
    _count: { records: 1, tasks: 0, deals: 0, contacts: 0 },
    assignee: null,
    partner: null,
  };
  const rows = [
    { ...base, id: "a", phone: "03-0000-1111", createdAt: new Date(0), updatedAt: new Date(2) },
    {
      ...base,
      id: "b",
      phone: "03-0000-2222",
      createdAt: new Date(1),
      updatedAt: new Date(1),
      address: "架空町",
    },
  ];
  const preview = await previewCustomerMerge(
    { customer: { findMany: () => Promise.resolve(rows) } } as never,
    "a",
    "b",
  );
  act(() => root.render(<Compare preview={preview} kinds={context.kinds} />));
  const inputs = host.querySelectorAll<HTMLInputElement>("input[type=radio]");
  expect(inputs).toHaveLength(2);
  expect(inputs[0]!.name).toBe("phone");
  expect(inputs[0]!.checked).toBe(true);
  expect(inputs[1]!.checked).toBe(false);
  act(() => inputs[1]!.click());
  expect(inputs[1]!.checked).toBe(true);
  expect(host.textContent).toContain("架空町");
});
it("消去は名前が一致するまで押せず、本人へのメールに会社名を入れる", () => {
  const preview = {
    id: "a",
    expectedRevision: 1,
    name: "架空商事",
    counts: {},
    partner: null,
    email: "a@example.invalid",
    company: "架空社",
  };
  act(() =>
    root.render(<EraseDialog open preview={preview as never} close={vi.fn()} done={vi.fn()} />),
  );
  const confirm = host.querySelector<HTMLButtonElement>("button[aria-disabled]")!;
  expect(confirm.disabled).toBe(true);
  const input = host.querySelector("input")!;
  const change = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  change("架空商事 ");
  expect(confirm.disabled).toBe(true);
  change("架空商事");
  expect(confirm.disabled).toBe(false);
  const url = new URL(noticeUrl(preview.email, preview.company));
  expect(decodeURIComponent(url.pathname)).toBe(preview.email);
  expect(url.searchParams.get("subject")).toBe("個人情報の消去について");
  const body = url.searchParams.get("body")!;
  expect(body).toContain(preview.company);
  expect(body.split("\n").length).toBeLessThanOrEqual(4);
});
