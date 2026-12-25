// @vitest-environment jsdom
import type { ReadingProposal } from "@niho-finance/db";
import userEvent from "@testing-library/user-event";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EmailEvidenceAttachments } from "../app/(app)/documents/_components/email-evidence";
import {
  mailReadingFailure,
  readingView,
} from "../app/(app)/documents/_components/reading-section";

const spies = vi.hoisted(() => ({ read: vi.fn(), refresh: vi.fn() }));
vi.mock("../app/(app)/documents/reading-actions", () => ({
  readDocumentAction: spies.read,
  applyDocumentReadingAction: vi.fn(),
}));
vi.mock("../app/(app)/documents/actions", () => ({
  separateEmailAttachmentsAction: vi.fn(),
  setEmailAttachmentDispositionAction: vi.fn(),
}));
vi.mock("../app/(app)/documents/_components/uploader", () => ({ Uploader: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: spies.refresh }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

const ID = "01K00000000000000000000000";
const REASON = "読み取りの API でエラーが起きました（HTTP 400）";
const SENTENCE = `読み取れませんでした（${REASON}）`;

const failedProposal: ReadingProposal = {
  status: "failed",
  readAt: new Date("2026-12-25T00:00:00Z"),
  provider: "anthropic",
  model: "claude-haiku-5-5",
  error: REASON,
  issues: [],
  foreignAmount: null,
  suggestedAccountId: null,
  rows: [],
  rates: [],
  registry: null,
  registryError: null,
  registrationStatus: "unknown",
  overseasUnregistered: false,
  allSaved: false,
  voided: false,
};

function viewInput(
  input: Partial<Parameters<typeof readingView>[0]> = {},
): Parameters<typeof readingView>[0] {
  return {
    documentId: ID,
    mime: "message/rfc822",
    readAsMessage: true,
    voided: false,
    proposal: failedProposal,
    reader: { enabled: true, model: "claude-haiku-5-5", invalidReason: null },
    ntaEnabled: false,
    ...input,
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function render(props: Partial<ComponentProps<typeof EmailEvidenceAttachments>> = {}) {
  act(() =>
    root.render(
      <EmailEvidenceAttachments
        id={ID}
        awaiting={false}
        canRead
        previouslyRead
        readingFailure={mailReadingFailure(viewInput())}
        separateAvailable={false}
        showManualHint={false}
        skipped={0}
        attachments={[]}
        {...props}
      />,
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("shows a stored failure of a mail when the page opens, in the words of a photo or PDF", () => {
  render();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(SENTENCE);
  expect(host.textContent).toContain("メールを読み取り直す");
  const photo = readingView(viewInput({ mime: "image/jpeg", readAsMessage: false }));
  expect(photo).toMatchObject({ state: "failed", message: SENTENCE });
});

it("keeps the failure in sight when reading is off", () => {
  render({ canRead: false });
  expect(host.textContent).toContain(SENTENCE);
  expect(host.textContent).not.toContain("メールを読み取り直す");
});

it("has no failure for an unread mail, a proposal or a mail read by its attachments", () => {
  expect(mailReadingFailure(viewInput({ proposal: null }))).toBeNull();
  expect(
    mailReadingFailure(viewInput({ proposal: { ...failedProposal, status: "proposed" } })),
  ).toBeNull();
  expect(mailReadingFailure(viewInput({ readAsMessage: false }))).toBeNull();
  render({ readingFailure: null });
  expect(host.textContent).not.toContain("読み取れませんでした");
});

it("draws the page again when reading again fails, and shows the reason once", async () => {
  spies.read.mockResolvedValue({
    ok: true,
    data: { status: "failed", issueCount: 0, error: REASON },
  });
  render();
  const button = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "メールを読み取り直す",
  )!;
  await act(() => userEvent.click(button));
  expect(spies.read).toHaveBeenCalledWith(ID);
  expect(spies.refresh).toHaveBeenCalledOnce();
  expect(host.textContent.split(REASON)).toHaveLength(2);
});
