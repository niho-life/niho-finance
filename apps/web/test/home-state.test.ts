import { describe, expect, it } from "vitest";
import { classifyHomeState } from "../app/(app)/_home/home-state";

describe("home state", () => {
  it("hides report cards until the book has a posted entry", () => {
    expect(classifyHomeState({ hasActiveWallets: false, hasPostedEntries: false })).toBe("empty");
    expect(classifyHomeState({ hasActiveWallets: true, hasPostedEntries: false })).toBe("empty");
  });

  it("keeps setup first until an active wallet exists, then shows the normal home", () => {
    expect(classifyHomeState({ hasActiveWallets: false, hasPostedEntries: true })).toBe("setup");
    expect(classifyHomeState({ hasActiveWallets: true, hasPostedEntries: true })).toBe("normal");
  });
});
