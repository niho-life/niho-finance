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
              taxRate: "10",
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
      { ...line, amount: "108", taxRate: "8" },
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
  const kind = { description: null, available: true, taxRate: "10" as const };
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
  const kind = { description: null, available: true, taxRate: "10" as const };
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
