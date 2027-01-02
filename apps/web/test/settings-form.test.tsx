// @vitest-environment jsdom
import { act, useState } from "react";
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

function Rows() {
  const [rows, setRows] = useState(["架空 太郎"]);
  const form = useSettingsForm(() => Promise.resolve({ ok: true, data: null } as const), {
    onSuccess: () => {},
  });
  return (
    <form {...form.props}>
      {rows.map((row) => (
        <input key={row} name="row" defaultValue={row} />
      ))}
      <button type="button" onClick={() => setRows([])}>
        行を削除
      </button>
      <button disabled={!form.dirty}>保存</button>
    </form>
  );
}

it("行を削除しただけでも保存できる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Rows />));
    const [remove, save] = host.querySelectorAll("button");
    expect(save?.disabled).toBe(true);
    await userEvent.setup().click(remove!);
    expect(save?.disabled).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

function Stored() {
  const [stored, setStored] = useState("架空商会");
  const form = useSettingsForm(
    (data) => {
      const typed = data.get("name") as string;
      data.set("shown", stored);
      setStored(typed.trim());
      return Promise.resolve({ ok: true, data: null } as const);
    },
    { onSuccess: () => {}, formKey: stored },
  );
  return (
    <form key={stored} {...form.props}>
      <input name="name" defaultValue={stored} />
      <button disabled={!form.dirty}>保存</button>
    </form>
  );
}

it("保存した値で作り直したフォームは、変更なしから始まる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const user = userEvent.setup();
  const input = () => host.querySelector("input")!;
  const save = () => host.querySelector("button")!;
  try {
    act(() => root.render(<Stored />));
    await user.type(input(), "東京 ");
    expect(save().disabled).toBe(false);
    await user.click(save());
    await vi.waitFor(() => expect(input().value).toBe("架空商会東京"));
    expect(save().disabled).toBe(true);
    await user.type(input(), "支店");
    expect(save().disabled).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
