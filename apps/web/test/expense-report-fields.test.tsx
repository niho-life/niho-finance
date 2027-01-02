// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReportEditor } from "../app/me/expenses/report-editor";

const save = vi.hoisted(() => vi.fn((_form: FormData) => ({ ok: true, data: "report" })));
vi.mock("../app/me/expenses/actions", () => ({ saveExpenseReportAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

it("申請で明細がないときだけエラーに移る", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<ReportEditor today="2026-12-01" types={[]} allowSubmit />));
    const submit = host.querySelector<HTMLButtonElement>('button[value="submit"]')!;
    await userEvent.click(submit);
    expect(document.activeElement?.textContent).toContain("明細を入れてください");
    expect(document.activeElement?.getAttribute("role")).toBe("alert");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("splits one saved receipt into two rates without replacing the first line", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  const line = {
    itemId: "example",
    spentOn: "2026-12-01" as const,
    amount: "110",
    description: "架空の購入",
    documentId: "receipt",
    taxRate: "10" as const,
    registration: "registered" as const,
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
  try {
    act(() =>
      root.render(
        <ReportEditor
          today="2026-12-01"
          report={{ id: "report", title: "架空の申請", comment: null, lines: [line] }}
          types={[
            {
              id: "example",
              name: "架空の費用",
              description: null,
              available: true,
              taxCategoryCode: "purchase_10",
              accountCode: "5300",
              unitPriceTenths: null,
            },
          ]}
        />,
      ),
    );
    await user.click(button("架空の費用"));
    await user.click(button("8% の金額を分ける"));
    await user.type(host.querySelector<HTMLInputElement>('input[id$="-amount"]')!, "108");
    await user.click(button("保存"));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const form = save.mock.calls[0]![0];
    expect(JSON.parse(form.get("lines") as string)).toEqual([
      line,
      { ...line, amount: "108", taxRate: "8", taxRateChosen: true },
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("shows the current price of a draft and asks for the number only where it matters", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  const kind = {
    description: null,
    available: true,
    taxCategoryCode: "purchase_10",
    accountCode: "5300",
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
  const field = (id: string) => host.querySelector('[id$="-' + id + '"]');
  try {
    act(() =>
      root.render(
        <ReportEditor
          today="2026-12-01"
          report={{
            id: "report",
            title: "架空の申請",
            comment: null,
            lines: [
              {
                itemId: "car",
                spentOn: "2026-12-01",
                amount: "31",
                description: "架空の移動",
                distance: {
                  departure: "架空駅",
                  arrival: "架空港",
                  direction: "round_trip",
                  distanceTenths: "15",
                  unitPriceTenths: 105,
                },
              },
              {
                itemId: "changed",
                spentOn: "2026-12-01",
                amount: "500",
                description: "架空の駐車",
              },
            ],
          }}
          allowSubmit
          types={[
            { ...kind, id: "car", name: "架空の車", unitPriceTenths: 155 },
            { ...kind, id: "changed", name: "架空の変更", unitPriceTenths: 200 },
            {
              ...kind,
              id: "coin",
              name: "架空の切手",
              unitPriceTenths: null,
              exception: "mailbox",
            },
            { ...kind, id: "goods", name: "架空の消耗品", unitPriceTenths: null },
          ]}
        />,
      ),
    );
    expect(host.textContent).toContain("46 円");
    expect(host.textContent).not.toContain("証憑がない明細 2 件");
    await user.click(button("架空の変更"));
    expect(field("km")).not.toBeNull();
    expect(field("rate")).toBeNull();
    expect(field("registration")).toBeNull();
    const select = host.querySelector<HTMLSelectElement>("select")!;
    await user.selectOptions(select, "coin");
    expect(field("rate")).not.toBeNull();
    expect(field("registration")).toBeNull();
    await user.selectOptions(select, "goods");
    expect(field("registration")).not.toBeNull();
    expect(field("number")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the route between kinds paid by distance, and the rate of the kind where it has no field", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  const kind = {
    description: null,
    available: true,
    taxCategoryCode: "purchase_10",
    accountCode: "5300",
  };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
  const field = <T extends HTMLElement>(id: string) =>
    host.querySelector<T>('[id$="-' + id + '"]')!;
  save.mockClear();
  try {
    act(() =>
      root.render(
        <ReportEditor
          today="2026-12-01"
          report={{
            id: "report",
            title: "架空の申請",
            comment: null,
            lines: [
              {
                itemId: "goods",
                spentOn: "2026-12-01",
                amount: "500",
                description: "架空の移動",
                documentId: "receipt",
                taxRate: "10",
                registration: "none",
              },
            ],
          }}
          types={[
            { ...kind, id: "goods", name: "架空の消耗品", unitPriceTenths: null },
            { ...kind, id: "car", name: "架空の車", unitPriceTenths: 150 },
            { ...kind, id: "bike", name: "架空の二輪車", unitPriceTenths: 100 },
          ]}
        />,
      ),
    );
    await user.click(button("架空の消耗品"));
    await user.selectOptions(field<HTMLSelectElement>("rate"), "8");
    await user.selectOptions(field<HTMLSelectElement>("kind"), "car");
    expect(host.querySelector('[id$="-rate"]')).toBeNull();
    await user.type(field("from"), "架空駅");
    await user.type(field("to"), "架空港");
    await user.type(field("km"), "12.5");
    await user.selectOptions(field<HTMLSelectElement>("kind"), "bike");
    expect(field<HTMLInputElement>("km").value).toBe("12.5");
    expect(host.textContent).toContain("金額 125 円");
    await user.click(button("保存"));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(JSON.parse(save.mock.calls[0]![0].get("lines") as string)).toMatchObject([
      {
        itemId: "bike",
        amount: "125",
        taxRate: "10",
        distance: {
          departure: "架空駅",
          arrival: "架空港",
          distanceTenths: "125",
          unitPriceTenths: 100,
        },
      },
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("offers 1% from 2027-04-01 and moves the rate of the kind with the date", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const user = userEvent.setup();
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
  const field = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[id$="-${id}"]`)!;
  const rate = () => field<HTMLSelectElement>("rate");
  const rates = () => [...rate().options].map((option) => option.textContent);
  const spend = (value: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    act(() =>
      root.render(
        <ReportEditor
          today="2027-03-31"
          report={{
            id: "report",
            title: "架空の申請",
            comment: null,
            lines: [
              {
                itemId: "food",
                spentOn: "2027-03-31",
                amount: "1080",
                description: "架空の飲み物",
                documentId: "receipt",
                taxRate: "8",
                registration: "registered",
              },
            ],
          }}
          types={[
            {
              id: "food",
              name: "架空の飲食",
              description: null,
              available: true,
              taxCategoryCode: "purchase_8r",
              accountCode: "5330",
              unitPriceTenths: null,
            },
          ]}
        />,
      ),
    );
    await user.click(button("架空の飲食"));
    expect(rates()).toEqual(["10%", "8%（軽減）"]);
    spend("2027-04-01");
    expect(rates()).toEqual(["10%", "8%（軽減）", "1%（飲食料品）"]);
    expect(rate().value).toBe("1");
    spend("2027-03-31");
    expect(rate().value).toBe("8");
    // What the claimant chose stays, and so does its option.
    spend("2027-04-01");
    await user.selectOptions(rate(), "8");
    spend("2027-04-02");
    expect(rate().value).toBe("8");
    await user.selectOptions(rate(), "1");
    spend("2027-03-30");
    expect(rate().value).toBe("1");
    expect(rates()).toContain("1%（飲食料品）");
    // 1% does not exist on that day: the line cannot be kept with it.
    await user.click(button("明細に入れる"));
    expect(host.textContent).toContain("税率 1% は利用日が 2027/04/01 以後");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps a rate picked by hand when the saved draft is opened again", async () => {
  const user = userEvent.setup();
  const types = [
    {
      id: "food",
      name: "架空の飲食",
      description: null,
      available: true,
      taxCategoryCode: "purchase_8r",
      accountCode: "5330",
      unitPriceTenths: null,
    },
  ];
  const saved = {
    itemId: "food",
    spentOn: "2027-03-31" as const,
    amount: "1080",
    description: "架空の飲み物",
    documentId: "receipt",
    taxRate: "8" as const,
    registration: "registered" as const,
  };
  type Saved = typeof saved & { taxRateChosen?: boolean };
  /** Opens the draft and runs `then` on its line. */
  async function open(
    line: Saved,
    then: (form: {
      button: (label: string) => HTMLElement;
      rate: () => HTMLSelectElement;
      date: () => HTMLInputElement;
    }) => Promise<void> | void,
  ) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
    try {
      act(() =>
        root.render(
          <ReportEditor
            today="2027-03-31"
            report={{ id: "report", title: "架空の申請", comment: null, lines: [line] }}
            types={types}
          />,
        ),
      );
      await user.click(button("架空の飲食"));
      await then({
        button,
        rate: () => host.querySelector<HTMLSelectElement>('[id$="-rate"]')!,
        date: () => host.querySelector<HTMLInputElement>('input[type="date"]')!,
      });
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  }
  const rateInApril = async (line: Saved) => {
    let value = "";
    await open(line, ({ rate, date }) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          date(),
          "2027-04-01",
        );
        date().dispatchEvent(new Event("input", { bubbles: true }));
      });
      value = rate().value;
    });
    return value;
  };
  save.mockClear();
  await open(saved, async ({ button, rate }) => {
    await user.selectOptions(rate(), "10");
    await user.selectOptions(rate(), "8");
    await user.click(button("保存"));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  });
  const [line] = JSON.parse(save.mock.calls[0]![0].get("lines") as string) as [Saved];
  expect(line).toMatchObject({ taxRate: "8", taxRateChosen: true });
  expect(await rateInApril(line)).toBe("8");
  expect(await rateInApril(saved)).toBe("1");
});
