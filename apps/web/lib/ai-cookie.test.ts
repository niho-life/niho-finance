import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAiCookie, startAiCookie } from "./ai-cookie";

const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: () => jar }));
vi.mock("./env", () => ({
  appEnv: () => ({ NIHO_FINANCE_APP_URL: process.env.NIHO_FINANCE_APP_URL }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
describe("AI の許可を始めたブラウザ", () => {
  it("相手と時刻を確かめ、許可時に消す", async () => {
    vi.stubEnv("NIHO_FINANCE_APP_URL", "https://app.example.invalid");
    vi.useFakeTimers();
    await startAiCookie("Claude");
    expect(jar.set).toHaveBeenCalledWith({
      name: "__Host-niho-ai",
      path: "/",
      value: "Claude:" + Date.now(),
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 1800,
    });
    await expect(checkAiCookie("Claude")).rejects.toThrow();
    jar.get.mockReturnValue({ value: "Claude:" + Date.now() });
    await expect(checkAiCookie("ChatGPT")).rejects.toThrow();
    vi.advanceTimersByTime(1799999);
    await checkAiCookie("Claude", true);
    expect(jar.set).toHaveBeenLastCalledWith({
      name: "__Host-niho-ai",
      path: "/",
      value: "",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 0,
    });
    vi.advanceTimersByTime(1);
    await expect(checkAiCookie("Claude")).rejects.toThrow();
  });
  it("開発の HTTP では通常の名前を使う", async () => {
    vi.stubEnv("NIHO_FINANCE_APP_URL", "http://localhost:3000");
    await startAiCookie("Claude");
    expect(jar.set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "niho-ai", secure: false }),
    );
  });
});
