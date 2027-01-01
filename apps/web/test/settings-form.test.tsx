// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";
import { useSettingsForm } from "@/components/settings/settings-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function Section({ name }: { name: string }) {
  const form = useSettingsForm(() => Promise.resolve({ ok: true, data: null } as const), {
    onSuccess: () => {},
  });
  return (
    <form {...form.props}>
      <input name={name} defaultValue="初期値" />
      <button disabled={!form.dirty || form.pending}>保存</button>
    </form>
  );
}

it("saves only the changed section and keeps the other section dirty", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  try {
    act(() =>
      root.render(
        <>
          <Section name="note" />
          <Section name="subject" />
        </>,
      ),
    );
    const [note, subject] = host.querySelectorAll("input");
    const [first, second] = host.querySelectorAll("button");
    expect(first?.disabled).toBe(true);
    await user.type(note!, "追加");
    await user.type(subject!, "変更");
    expect(first?.disabled).toBe(false);
    await user.click(first!);
    expect(first?.disabled).toBe(true);
    expect(second?.disabled).toBe(false);
    expect(subject?.value).toBe("初期値変更");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
