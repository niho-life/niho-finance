// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { MonthlyCloseButton } from "../app/(app)/closing/_components/monthly-close-button";
import type { MonthlyCloseAvailability } from "@niho-finance/db";

const actions = vi.hoisted(() => ({
  preview: vi.fn(),
  close: vi.fn(),
}));

vi.mock("../app/(app)/closing/actions", () => ({
  previewMonthlyCloseAction: actions.preview,
  closeMonthlyPeriodAction: actions.close,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/ui/modal-dialog", () => ({ useModalDialog: vi.fn() }));

const available: MonthlyCloseAvailability = {
  state: "available",
  fiscalYearId: "fixture-year",
  no: 43,
  target: "2047-05-31",
  ended: false,
};

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  actions.preview.mockReset();
  actions.close.mockReset();
});

it("shows the close range and the blocking expense count in its confirmation", async () => {
  actions.preview.mockResolvedValue({
    ok: true,
    data: {
      fiscalYearId: "fixture-year",
      no: 43,
      target: "2047-05-31",
      ended: false,
      range: { direction: "close", from: "2047-04-01", to: "2047-05-31" },
      count: 4,
      waitingExpenses: 1,
      pendingChecks: 2,
    },
  });
  const host = document.createElement("div");
  root = createRoot(host);
  act(() => {
    root?.render(<MonthlyCloseButton month="2047-05" availability={available} />);
  });
  const openButton = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "5月を締める",
  );
  expect(openButton?.className).toContain("bg-surface");
  await act(async () => {
    openButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(host.textContent).toContain("4月・5月を締めます");
  expect(host.textContent).toContain("5 月は終わっていません");
  expect(host.textContent).toContain("対象の仕訳 4 件");
  expect(host.textContent).toContain("未完了の確認 2 件があります。");
  expect(host.textContent).toContain("明細待ちの経費 1 件が残っているため締められません。");
  expect(host.querySelector('a[href="/expenses/waiting"]')?.textContent).toBe(
    "明細待ちの経費を確認",
  );
  expect(
    [...host.querySelectorAll("button")].find((button) => button.textContent === "締める")
      ?.disabled,
  ).toBe(true);
});
