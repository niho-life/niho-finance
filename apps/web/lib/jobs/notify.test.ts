import { describe, expect, it } from "vitest";
import { notificationMessage } from "./notify";

describe("notification email", () => {
  it("includes the event count and an authenticated page link only", () => {
    const message = notificationMessage(
      "approval_requested",
      ["one", "two", "three"],
      "https://example.test",
    );
    expect(message.subject).toBe("承認待ちの申請が 3 件あります");
    expect(message.text).toBe("3 件\n\nhttps://example.test/me/expenses\n");
    expect(message.text).not.toMatch(/円|口座|マイナンバー/);
  });
});
