// @vitest-environment jsdom
// Requires features: payroll
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi, beforeEach, afterEach } from "vitest";
import userEvent from "@testing-library/user-event";
import { CsvButton } from "@/app/(app)/employees/csv-sheet";
import { Sheet } from "@/components/ui/sheet";
import { EmployeeSheet } from "@/app/(app)/payroll/employees/employee-sheet";
import { RequestForm } from "@/app/(app)/payroll/employees/onboarding/forms";
vi.mock("@/app/(app)/employees/actions", () => ({ previewAction: vi.fn(), importAction: vi.fn() }));
const save = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/payroll/actions", () => ({ saveEmployeeAction: save }));
vi.mock("@/app/(app)/payroll/employees/onboarding/actions", () => ({
  requestOnboardingAction: request,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("給与からも同じ CSV シートを開き、経理の見本はメールを省く", async () => {
  act(() => root.render(<CsvButton owner={false} />));
  await act(() => userEvent.click(host.querySelector("button")!));
  expect(host.querySelector("dialog[open]")?.textContent).toContain("従業員の一括登録");
  expect(decodeURIComponent(host.querySelector("a")!.href)).not.toContain("メール");
});

it("入力中の検証では移動しない", () => {
  const draw = (invalid: boolean) =>
    act(() =>
      root.render(
        <Sheet open title="登録" onClose={vi.fn()}>
          <form>
            <input aria-label="名前" />
            <input aria-invalid={invalid} />
          </form>
        </Sheet>,
      ),
    );
  draw(false);
  const input = host.querySelector("input")!;
  input.focus();
  draw(true);
  expect(document.activeElement).toBe(input);
});

it("従業員の追加で footer から送信すると先頭の入力に戻る", async () => {
  save.mockResolvedValue({
    ok: false,
    error: "確認",
    fieldErrors: { hiredOn: "入社日", name: "名前" },
  });
  act(() =>
    root.render(
      <EmployeeSheet
        employee={null}
        firstPerson={false}
        gradeTool={{ available: false, reason: "設定" }}
        linkableUsers={null}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    ),
  );
  const submit = host.querySelector<HTMLButtonElement>('footer button[type="submit"]')!;
  const name = host.querySelector<HTMLInputElement>('input[id$="-name"]')!;
  for (let i = 0; i < 2; i++) {
    await act(() => userEvent.click(submit));
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
  }
});
it("手続きだけなら閉じたまま、依頼の登録後に URL を渡す", async () => {
  request.mockResolvedValue({ ok: true, data: { id: "request" } });
  const writeText = vi.fn();
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
  act(() =>
    root.render(
      <RequestForm
        employees={[
          {
            id: "person",
            name: "架空 花子",
            hiredOn: "2026-04-01",
            signedIn: false,
            kind: "employee",
          },
        ]}
        initialId="person"
        appUrl=""
        entrance={undefined}
        mailMode="log"
      />,
    ),
  );
  expect(host.querySelector("dialog[open]")).toBeNull();
  await act(() => user.click(host.querySelector("button")!));
  await act(() =>
    user.type(host.querySelector<HTMLInputElement>('[name="email"]')!, "test@example.com"),
  );
  await act(() => user.click(host.querySelector<HTMLButtonElement>("footer button")!));
  expect(host.textContent).toContain("本人に渡す URL");
  expect(host.textContent).not.toContain("IAP");
  await act(() =>
    user.click([...host.querySelectorAll("button")].find((b) => b.textContent === "URL をコピー")!),
  );
  expect(writeText).toHaveBeenCalledWith(window.location.origin);
  await act(() =>
    user.click([...host.querySelectorAll("button")].find((b) => b.textContent === "閉じる")!),
  );
  expect(push).toHaveBeenCalledWith("/payroll/employees/onboarding?id=request");
});
