// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MoreMenu } from "../components/ui/more-menu";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <MoreMenu>
        <a href="/example">書類の設定</a>
      </MoreMenu>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("closes on Escape and returns focus to the opener", () => {
  const opener = host.querySelector("button")!;
  const dialog = host.querySelector("dialog")!;
  opener.focus();
  act(() => opener.click());
  expect(dialog.open).toBe(true);
  act(() => {
    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("closes when the backdrop is clicked", () => {
  const opener = host.querySelector("button")!;
  const dialog = host.querySelector("dialog")!;
  act(() => opener.click());
  act(() => dialog.click());
  expect(dialog.open).toBe(false);
});

it("stays while a dialog opened from it is shown, and closes with it", () => {
  act(() =>
    root.render(
      <MoreMenu>
        <dialog data-child>確認</dialog>
      </MoreMenu>,
    ),
  );
  const menu = host.querySelector("dialog")!;
  const child = host.querySelector<HTMLDialogElement>("[data-child]")!;
  act(() => host.querySelector("button")!.click());
  act(() => child.showModal());
  expect(menu.open).toBe(true);
  act(() => child.close());
  expect(menu.open).toBe(false);
});
