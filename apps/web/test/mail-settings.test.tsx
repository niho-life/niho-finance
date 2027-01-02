// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { personalDataCipher, type Db } from "@niho-finance/db";
import { MailForm } from "@/app/(app)/settings/mail/mail-form";
import { mailSettings } from "@/app/(app)/settings/mail/settings";
import { testMailAction } from "@/app/(app)/settings/mail/actions";

const rows = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
const record = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  getPrismaClient: () => ({}),
  mailSenderRows: rows,
  saveMailCandidate: save,
  recordMailTest: record,
}));
vi.mock("@/lib/authz", () => ({ authorizeAction: () => null }));
vi.mock("@/lib/actor", () => ({ actor: () => "owner@example.com" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/lib/mail", async (original) => ({
  ...(await original<object>()),
  sendMail: () => ({ ok: true, transport: "smtp" }),
}));
afterEach(() => vi.unstubAllEnvs());

it("試しの送信後の表示と応答に秘密を含めず、種類を切り替えられる", async () => {
  vi.stubEnv("NIHO_FINANCE_MAIL", "");
  vi.stubEnv(
    "NIHO_FINANCE_PERSONAL_DATA_KEYS",
    JSON.stringify({ active: "test", keys: { test: Buffer.alloc(32, 1).toString("base64url") } }),
  );
  const secret = "fixture-secret";
  const passwordCipher = personalDataCipher().encrypt(secret, { field: "mail_sender", id: "test" });
  const candidate = {
    id: "test",
    status: "candidate",
    purpose: "customer",
    kind: "google",
    host: "smtp.gmail.com",
    port: 465,
    username: "owner@example.com",
    fromName: "架空商事",
    fromAddress: "from@example.com",
    passwordCipher,
    testTo: "owner@example.com",
    testedAt: new Date(),
    testResult: "sent",
    stoppedAt: null,
  };
  save.mockReturnValue(candidate);
  const form = new FormData();
  form.set("password", secret);
  expect(await testMailAction(form)).toEqual({ ok: true, data: null });
  expect(record).toHaveBeenCalledWith({}, "test", "sent");
  rows.mockReturnValue([
    candidate,
    { ...candidate, id: "old", status: "active", stoppedAt: new Date(), stopReason: "auth" },
  ]);
  const settings = await mailSettings({
    documentMailSchedule: { findMany: () => [] },
  } as unknown as Db);
  expect(JSON.stringify(settings)).not.toContain(secret);
  expect(JSON.stringify(settings)).not.toContain(passwordCipher);
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    act(() => root.render(<MailForm settings={settings} />));
    expect(element.innerHTML).not.toContain(secret);
    expect(element.textContent).toContain("owner@example.com へ試しのメールを送りました");
    expect(element.textContent).toContain("届いたので切り替える");
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      "3 回続けて断られました",
    );
    expect(element.querySelector("a")?.href).toBe("https://myaccount.google.com/apppasswords");
    const select = element.querySelector("select")!;
    act(() => {
      select.value = "smtp";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(element.querySelector('[name="host"]')).toBeTruthy();
    expect(element.querySelector('[name="port"]')).toBeTruthy();
    expect(element.querySelector("a")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
