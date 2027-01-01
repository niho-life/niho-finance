// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoticeEditor } from "../app/(app)/payables/contracts/[id]/notice/editor";

const save = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/payables/contracts/[id]/notice/actions", () => ({ saveNoticeAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  save.mockReset().mockResolvedValue({ ok: true, data: null });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root.render(
      <NoticeEditor
        id="contract"
        partnerId="partner"
        today="2026-12-20"
        subject={false}
        renewal="end"
        terminationOn="2027-02-28"
        documents={[]}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const sent = async () => {
  const button = [...container.querySelectorAll("button")].find(
    (node) => node.textContent === "更新方針を保存する",
  )!;
  await userEvent.setup().click(button);
  return Object.fromEntries(save.mock.lastCall![3] as FormData);
};

it("keeps the recorded termination when the contract is saved again", async () => {
  expect(await sent()).toEqual({ renewal: "end", terminationOn: "2027-02-28" });
});

it("asks for a termination only for a contract that ends", async () => {
  await userEvent.setup().selectOptions(container.querySelector('[name="renewal"]')!, "renew");
  expect(container.querySelector('[name="terminationOn"]')).toBeNull();
  expect(await sent()).toEqual({ renewal: "renew" });
});
