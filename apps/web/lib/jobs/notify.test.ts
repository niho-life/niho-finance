import { describe, expect, it } from "vitest";
import { features } from "../../features";
import { notificationMessage } from "./notify";

describe("notification email", () => {
  it("includes the event count and an authenticated page link only", () => {
    const message = notificationMessage(
      "approval_requested",
      ["one", "two", "three"],
      "https://example.test",
    );
    expect(message.subject).toBe("承認待ちの申請が 3 件あります");
    const path = features.some((feature) => feature.PaymentsPage) ? "/me/expenses" : "/me";
    expect(message.text).toBe(`3 件\n\nhttps://example.test${path}\n`);
    expect(message.text).not.toMatch(/円|口座|マイナンバー/);
  });
});
