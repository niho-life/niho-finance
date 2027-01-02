// @vitest-environment jsdom
// Requires features: library
import type { LibrarySheet } from "@niho-finance/db/library-body";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RowSheet } from "../app/library/editor/row-sheet";

vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const sheet: LibrarySheet = {
  columns: [
    { id: "namae1", name: "名前", type: "text", width: 160 },
    { id: "kingaku", name: "金額", type: "number", width: 120 },
  ],
  rows: [{ id: "gyou01", cells: { namae1: "机", kingaku: "12000" } }],
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reflects text and number input before leaving the field", () => {
  const onCell = vi.fn();
  act(() =>
    root.render(
      <RowSheet
        sheet={sheet}
        row={sheet.rows[0]!}
        index={0}
        count={1}
        editable
        look={() => undefined}
        onCell={onCell}
        onGo={() => {}}
        onRemove={null}
        onClose={() => {}}
      />,
    ),
  );
  const fields = host.querySelectorAll("textarea");
  for (const [index, value] of ["机と椅子", "12001"].entries()) {
    act(() => {
      const field = fields[index]!;
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  expect(onCell).toHaveBeenCalledWith("namae1", "机と椅子");
  expect(onCell).toHaveBeenCalledWith("kingaku", "12001");
  expect(document.activeElement).toBe(fields[1]);
});
