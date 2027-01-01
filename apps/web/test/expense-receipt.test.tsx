// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReadingSummary } from "@/lib/documents/reading-wait";
import { ReportEditor } from "../app/me/expenses/report-editor";

const upload = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn<(form: FormData) => unknown>());
const card = vi.hoisted(() => vi.fn());
const states = vi.hoisted(() => ({
  summaries: new Map<string, ReadingSummary>(),
  timedOut: false,
  notify: undefined as ((reading: ReadingSummary) => void) | undefined,
}));
vi.mock("../app/me/expenses/actions", () => ({
  uploadExpenseReceiptAction: upload,
  saveExpenseReportAction: save,
  submitCardReceiptAction: card,
}));
vi.mock("@/lib/documents/use-reading-states", () => ({
  useReadingStates: (_ids: string[], _path: string, notify: (reading: ReadingSummary) => void) => {
    states.notify = notify;
    return states;
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const user = userEvent.setup();
const field = (name: string) => host.querySelector<HTMLInputElement>('[id$="-' + name + '"]')!;
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find((node) => node.textContent?.trim() === name)!;
const photo = (name: string) => new File(["image"], name + ".jpg", { type: "image/jpeg" });
function deferredUpload() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

const read: ReadingSummary = {
  id: "first",
  recordable: false,
  staged: false,
  state: "ready",
  date: "2026-12-18",
  partnerName: "架空の店",
  amount: "1320",
  rates: [{ rate: 8, amount: "1320" }],
};
const render = () =>
  act(() =>
    root.render(
      <ReportEditor
        today="2026-12-31"
        autoRead
        cardAvailable
        types={[
          {
            id: "goods",
            name: "架空の費用",
            description: null,
            taxCategoryCode: "purchase_10",
            accountCode: "5300",
            available: true,
            unitPriceTenths: null,
          },
          {
            id: "limited",
            name: "架空の特例の費用",
            description: null,
            taxCategoryCode: "purchase_10",
            accountCode: "5300",
            available: true,
            unitPriceTenths: null,
            exception: "small",
          },
          {
            id: "outside",
            name: "架空の対象外",
            description: null,
            taxCategoryCode: "purchase_out",
            accountCode: "5300",
            available: true,
            unitPriceTenths: null,
          },
        ]}
      />,
    ),
  );
beforeEach(() => {
  vi.clearAllMocks();
  document.body.appendChild(host);
  root = createRoot(host);
  states.timedOut = false;
  states.summaries.clear();
  upload.mockResolvedValue({ ok: true, data: { id: "first", reading: true } });
  save.mockResolvedValue({ ok: true, data: "saved" });
  card.mockResolvedValue({ ok: true, data: "submitted" });
  render();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("preserves touched fields and accepts individual suggestions", async () => {
  await user.upload(field("receipt"), photo("first"));
  await user.selectOptions(field("kind"), "goods");
  await user.type(field("amount"), "2");
  await user.clear(field("amount"));
  await user.clear(field("date"));
  await user.type(field("date"), "2026-12-31");
  await user.selectOptions(field("rate"), "8");
  await user.selectOptions(field("rate"), "10");
  await user.selectOptions(field("registration"), "none");
  states.summaries.set("first", read);
  act(() => states.notify?.(read));
  render();
  expect(field("date").value).toBe("2026-12-31");
  expect(field("registration").value).toBe("none");
  expect(field("amount").value).toBe("");
  expect(field("rate").value).toBe("10");
  expect(field("detail").value).toBe("架空の店");
  await user.click(button("読み取り 1,320 円"));
  expect(field("amount").value).toBe("1320");
  await user.click(button("読み取り 8%"));
  expect(field("rate").value).toBe("8");
});

it("discards a late result and splits only on request", async () => {
  const late = deferredUpload();
  upload
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ok: true, data: { id: "second", reading: true } });
  await user.upload(field("receipt"), photo("first"));
  await user.upload(field("receipt"), photo("second"));
  states.summaries.set("second", {
    ...read,
    id: "second",
    rates: [
      { rate: 10, amount: "1100" },
      { rate: 8, amount: "220" },
    ],
  });
  states.summaries.set("first", { ...read, amount: "999" });
  render();
  act(() => states.notify?.(states.summaries.get("second")!));
  await act(() => {
    late.resolve({ ok: true, data: { id: "first", reading: true } });
    return late.promise.then(() => {});
  });
  act(() => states.notify?.(read));
  expect(upload).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(host.textContent).toContain("読み取り済み"));
  await vi.waitFor(() => expect(field("amount").value).toBe("1320"));
  expect(field("date").value).toBe(read.date);
  await user.selectOptions(field("kind"), "goods");
  expect(host.textContent).not.toContain("合計");
  await user.click(button("8% の 220 円を分ける"));
  expect(host.textContent).not.toContain("読み取り 1,320 円");
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(JSON.parse(save.mock.calls[0]![0].get("lines") as string)).toMatchObject([
    { amount: "1100", taxRate: "10", documentId: "second" },
    { amount: "220", taxRate: "8", documentId: "second" },
  ]);
});

const ofRates = (rates: readonly (readonly [10 | 8 | 1, string])[]): ReadingSummary => ({
  ...read,
  date: "2027-04-01",
  amount: String(rates.reduce((sum, [, amount]) => sum + Number(amount), 0)),
  rates: rates.map(([rate, amount]) => ({ rate, amount })),
});
const savedLines = () => JSON.parse(save.mock.calls[0]![0].get("lines") as string) as unknown;

it.each(["10", "8"])("splits 10%%, 8%% and 1%% at once from a line at %s%%", async (from) => {
  await user.upload(field("receipt"), photo("first"));
  const three = ofRates([
    [10, "1100"],
    [8, "1080"],
    [1, "1010"],
  ]);
  states.summaries.set("first", three);
  act(() => states.notify?.(three));
  render();
  await user.selectOptions(field("kind"), "goods");
  await user.selectOptions(field("rate"), from);
  expect(field("amount").value).toBe("3190");
  await user.click(button("税率ごとに分ける"));
  expect(field("rate").value).toBe("1");
  expect(host.textContent).not.toContain("分ける");
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(savedLines()).toMatchObject([
    { amount: "1100", taxRate: "10", documentId: "first" },
    { amount: "1080", taxRate: "8", documentId: "first" },
    { amount: "1010", taxRate: "1", documentId: "first" },
  ]);
});

it("does not split a receipt by rate for a kind without one", async () => {
  await user.upload(field("receipt"), photo("first"));
  const two = ofRates([
    [10, "1100"],
    [8, "1080"],
  ]);
  states.summaries.set("first", two);
  act(() => states.notify?.(two));
  render();
  await user.selectOptions(field("kind"), "outside");
  expect(field("amount").value).toBe("2180");
  expect(host.textContent).not.toContain("分ける");
  await user.selectOptions(field("kind"), "goods");
  expect(button("8% の 1,080 円を分ける")).toBeDefined();
});

it("splits a receipt of 8% and 1% without leaving 10%, and only its whole amount", async () => {
  await user.upload(field("receipt"), photo("first"));
  const food = ofRates([
    [8, "1080"],
    [1, "1010"],
  ]);
  states.summaries.set("first", food);
  act(() => states.notify?.(food));
  render();
  await user.selectOptions(field("kind"), "goods");
  expect(field("rate").value).toBe("10");
  await user.clear(field("amount"));
  await user.type(field("amount"), "1080");
  expect(host.textContent).not.toContain("分ける");
  await user.clear(field("amount"));
  await user.type(field("amount"), "2090");
  await user.click(button("1% の 1,010 円を分ける"));
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(savedLines()).toMatchObject([
    { amount: "1080", taxRate: "8" },
    { amount: "1010", taxRate: "1" },
  ]);
});

it("takes the 1% read from a receipt, also after a kind without a rate", async () => {
  await user.upload(field("receipt"), photo("first"));
  const food: ReadingSummary = {
    ...read,
    date: "2027-04-01",
    rates: [{ rate: 1, amount: "1320" }],
  };
  states.summaries.set("first", food);
  act(() => states.notify?.(food));
  render();
  await user.selectOptions(field("kind"), "goods");
  expect(field("rate").value).toBe("1");
  await user.selectOptions(field("kind"), "outside");
  await user.selectOptions(field("kind"), "goods");
  expect(field("rate").value).toBe("1");
});

it("does not offer a split for a receipt with a single rate", async () => {
  await user.upload(field("receipt"), photo("first"));
  await user.selectOptions(field("kind"), "goods");
  await user.type(field("amount"), "1320");
  await user.type(field("detail"), "架空の店");
  expect(host.textContent).toContain("を分ける");
  const single = { ...read, rates: [{ rate: 10, amount: "1320" }] } satisfies ReadingSummary;
  states.summaries.set("first", single);
  act(() => states.notify?.(single));
  render();
  expect(host.textContent).not.toContain("を分ける");
});

it("starts the rate over after a kind without one", async () => {
  await user.selectOptions(field("kind"), "goods");
  await user.selectOptions(field("rate"), "8");
  await user.selectOptions(field("kind"), "outside");
  await user.selectOptions(field("kind"), "goods");
  expect(field("rate").value).toBe("10");
  await user.type(field("amount"), "100");
  await user.type(field("detail"), "架空の店");
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(JSON.parse(save.mock.calls[0]![0].get("lines") as string)).toMatchObject([
    { taxRate: "10", registration: "unknown" },
  ]);
});

it("counts the parts of one receipt together for the limit and the registration number", async () => {
  await user.upload(field("receipt"), photo("first"));
  await user.selectOptions(field("kind"), "limited");
  await user.type(field("amount"), "6000");
  await user.type(field("detail"), "架空の店");
  expect(field("registration")).toBeNull();
  await user.click(button("8% の金額を分ける"));
  await user.type(field("amount"), "3999");
  expect(field("registration")).toBeNull();
  await user.clear(field("amount"));
  await user.type(field("amount"), "6000");
  await user.selectOptions(field("registration"), "none");
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(JSON.parse(save.mock.calls[0]![0].get("lines") as string)).toMatchObject([
    { amount: "6000", taxRate: "10", registration: "none" },
    { amount: "6000", taxRate: "8", registration: "none" },
  ]);
});

it("keeps the title while the payment method is switched", async () => {
  await user.type(field("title"), "架空の題");
  await user.selectOptions(field("payment"), "card");
  await user.selectOptions(field("payment"), "claim");
  expect(field("title").value).toBe("架空の題");
});

it.each(["off", "manual", "timeout"])("saves a manual line with reading %s", async (mode) => {
  upload.mockResolvedValueOnce({ ok: true, data: { id: "first", reading: mode !== "off" } });
  if (mode === "manual") states.summaries.set("first", { ...read, state: "manual" });
  states.timedOut = mode === "timeout";
  await user.upload(field("receipt"), photo("first"));
  expect(host.textContent?.includes("手で入力")).toBe(mode !== "off");
  expect(host.textContent).not.toContain("読み取り中");
  await user.type(field("amount"), "100");
  await user.type(field("detail"), "架空の店");
  await user.selectOptions(field("kind"), "goods");
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
});

it("lets the applicant remove a failed attachment and save the line", async () => {
  upload.mockRejectedValueOnce(new Error("send failed"));
  await user.upload(field("receipt"), photo("failed"));
  await user.type(field("amount"), "100");
  await user.type(field("detail"), "架空の店");
  await user.selectOptions(field("kind"), "goods");
  await user.click(button("下書きに保存"));
  expect(save).not.toHaveBeenCalled();
  await user.click(button("領収書を外す"));
  await user.click(button("下書きに保存"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(JSON.parse(save.mock.calls[0]![0].get("lines") as string)).toMatchObject([
    { documentId: null, amount: "100" },
  ]);
});

it("waits for the chosen photo before submitting a company card receipt", async () => {
  const pending = deferredUpload();
  upload.mockReturnValueOnce(pending.promise);
  await user.selectOptions(field("payment"), "card");
  await user.upload(field("receipt"), photo("first"));
  await user.type(field("amount"), "100");
  await user.type(field("detail"), "架空の店");
  await user.selectOptions(field("kind"), "goods");
  await user.click(button("領収書を提出する"));
  expect(card).not.toHaveBeenCalled();
  await act(() => {
    pending.resolve({ ok: true, data: { id: "first", reading: false } });
    return pending.promise.then(() => {});
  });
  expect(card).toHaveBeenCalledWith(
    expect.objectContaining({ documentId: "first", amount: "100" }),
  );
  expect(save).not.toHaveBeenCalled();
});
