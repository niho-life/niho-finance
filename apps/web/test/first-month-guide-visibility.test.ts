import { describe, expect, it } from "vitest";
import { shouldRenderFirstMonthGuide } from "../app/(app)/_components/first-month-guide-visibility";

describe("first month guide priority", () => {
  it("keeps unfinished setup visible and open when the home is prioritized", () => {
    expect(shouldRenderFirstMonthGuide({ visible: false, allDone: false }, true)).toBe(true);
  });

  it("does not pin a guide after every step is done", () => {
    expect(shouldRenderFirstMonthGuide({ visible: false, allDone: true }, true)).toBe(false);
  });

  it("still honors an explicit request to show a completed guide", () => {
    expect(shouldRenderFirstMonthGuide({ visible: true, allDone: true }, true)).toBe(true);
    expect(shouldRenderFirstMonthGuide(null, true)).toBe(false);
  });
});
