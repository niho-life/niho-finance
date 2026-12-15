// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InfoButton } from "../components/ui/info-button";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let active: HTMLElement | null;

/** JSDOM supplies button activation. This adapter models the browser's declarative popover. */
function setPopover(next: HTMLElement | null) {
  const previous = active;
  active = next;
  if (previous) previous.style.display = "none";
  if (next) next.style.display = "inline";
  previous?.dispatchEvent(
    Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }),
  );
  next?.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "closed", newState: "open" }));
}

function click(event: MouseEvent) {
  const trigger = (event.target as HTMLElement).closest("button[popovertarget]");
  const id = trigger?.getAttribute("popovertarget");
  if (!id) return;
  const next = document.getElementById(id);
  setPopover(active === next ? null : next);
}

function keydown(event: KeyboardEvent) {
  if (event.key === "Escape" && active) setPopover(null);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  document.addEventListener("click", click);
  document.addEventListener("keydown", keydown);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  active = null;
  act(() =>
    root.render(
      <>
        <InfoButton label="表示単位">各金額は千円未満切り捨て</InfoButton>
        <InfoButton label="決算整理">調整仕訳の表示</InfoButton>
      </>,
    ),
  );
});

afterEach(() => {
  document.removeEventListener("click", click);
  document.removeEventListener("keydown", keydown);
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["click", "{Enter}", " "])(
  "opens by %s and restores focus after Escape",
  async (method) => {
    const input = userEvent.setup();
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="表示単位について"]')!;
    const panel = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(host.querySelectorAll('button[aria-label="表示単位について"]')).toHaveLength(1);
    expect(panel.getAttribute("popover")).toBe("auto");
    trigger.focus();
    await act(async () => {
      if (method === "click") await input.click(trigger);
      else await input.keyboard(method);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(panel);
    await act(async () => {
      await input.keyboard("{Escape}");
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  },
);

it("opens one popover when moving between headings", async () => {
  const input = userEvent.setup();
  const [one, two] = host.querySelectorAll<HTMLButtonElement>("button");
  await act(async () => {
    await input.click(one!);
  });
  await act(async () => {
    await input.click(two!);
  });
  expect(one?.getAttribute("aria-expanded")).toBe("false");
  expect(two?.getAttribute("aria-expanded")).toBe("true");
});
