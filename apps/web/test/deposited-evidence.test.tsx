// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DepositedEvidence, type DepositedFile } from "../components/app-shell/deposited-evidence";
import type { ReadingSummary } from "../lib/documents/reading-wait";

/* 13-documents §4.2: a photo is cancelled right where it was deposited. */

const discard = vi.hoisted(() => vi.fn());
const readings = vi.hoisted(() => new Map<string, unknown>());

vi.mock("../app/(app)/documents/actions", () => ({ discardDocumentAction: discard }));
vi.mock("@/lib/documents/use-reading-states", () => ({
  useReadingStates: () => ({ summaries: readings, timedOut: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const summary = (id: string, staged: boolean): ReadingSummary => ({
  id,
  state: "ready",
  date: "2026-10-02",
  amount: "2500",
  partnerName: "架空書店",
  recordable: true,
  staged,
});

const closed = vi.fn<() => void>();

function Sheet() {
  const [files, setFiles] = useState<DepositedFile[]>([
    { id: "a", name: "a.jpg" },
    { id: "b", name: "b.pdf" },
  ]);
  return (
    <dialog
      open
      onClose={(event) => {
        if (event.target === event.currentTarget) closed();
      }}
    >
      <DepositedEvidence
        files={files}
        onDiscarded={(id) => setFiles((previous) => previous.filter((file) => file.id !== id))}
      />
    </dialog>
  );
}

describe("DepositedEvidence", () => {
  let container: HTMLDivElement;
  let root: Root;
  const buttons = (label: string) =>
    [...container.querySelectorAll("button")].filter((button) => button.textContent === label);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
    readings.clear();
    readings.set("a", summary("a", true));
    readings.set("b", summary("b", false));
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() => root.render(<Sheet />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("offers 取り消す only for what can still be cancelled, and takes it off the list", async () => {
    discard.mockResolvedValue({ ok: true, data: null });
    expect(buttons("取り消す")).toHaveLength(1);
    await userEvent.click(buttons("取り消す")[0]!);
    expect(container.textContent).toContain("写真と読み取った内容を消します。元に戻せません。");
    expect(discard).not.toHaveBeenCalled();
    await userEvent.click(buttons("写真を消す")[0]!);
    expect(discard).toHaveBeenCalledExactlyOnceWith("a");
    expect(container.textContent).toContain("1 枚を預けました");
    expect(container.textContent).not.toContain("a.jpg");
    expect(closed).not.toHaveBeenCalled();
  });

  it("keeps the photo on the list with the reason when the cancel is refused", async () => {
    discard.mockResolvedValue({ ok: false, error: "この証憑は登録に使ったか、保管しています" });
    await userEvent.click(buttons("取り消す")[0]!);
    await userEvent.click(buttons("写真を消す")[0]!);
    expect(container.textContent).toContain("この証憑は登録に使ったか、保管しています");
    expect(container.textContent).toContain("2 枚を預けました");
  });
});
