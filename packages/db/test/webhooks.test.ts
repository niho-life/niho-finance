import { expect, it } from "vitest";
import { webhookOutcome } from "../src/webhooks";

const now = new Date("2027-01-01T00:00:00Z");
it.each([5, 15, 60, 180, 360, 720, 1440])("再試行間隔 %i 分", (minutes) => {
  const attempt = [5, 15, 60, 180, 360, 720, 1440].indexOf(minutes) + 1;
  const result = webhookOutcome(attempt, "503", now);
  expect(result.state).toBe("waiting");
  expect(result.nextAt.getTime() - now.getTime()).toBe(minutes * 60_000);
});
it("2xx で完了、410 と 8 回目の失敗で停止", () => {
  expect(webhookOutcome(8, "204", now).state).toBe("sent");
  expect(webhookOutcome(1, "410", now).state).toBe("stopped");
  expect(webhookOutcome(8, "timeout", now).state).toBe("stopped");
});
