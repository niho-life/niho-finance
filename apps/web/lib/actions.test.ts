import { expect, it, vi } from "vitest";
import { loadActions } from "./actions";
import { currentUser } from "./authz";
import { readBackupStatus } from "./backup/status";

vi.mock("./mail/source", () => ({ mailSources: () => ({ status: {} }) }));
vi.mock("./authz", () => ({ currentUser: vi.fn(), payrollVisibility: () => ({}) }));
vi.mock("./backup/status", () => ({ readBackupStatus: vi.fn() }));
vi.mock("./timestamp/config", () => ({ timestampConfig: () => null }));
vi.mock("./data", () => ({ db: () => ({}) }));
vi.mock("@niho-finance/db", () => ({
  canHandleCustomers: () => true,
  countNotificationFailures: () => 0,
  loadActionCenter: vi.fn(),
}));
import { loadActionCenter } from "@niho-finance/db";

it("管理者の要対応に最後の成功または設定の日時を渡す", async () => {
  const since = "2027-01-01T00:00:00Z";
  const lastAt = "2027-01-02T00:00:00Z";
  const user = {
    state: "registered",
    role: "owner",
    id: "example",
    email: "owner@example.com",
    name: null,
  } as const;
  vi.mocked(currentUser).mockResolvedValue(user);
  const outside = {
    since,
    lastAt: null,
    lastName: null,
    failedAt: null,
    failure: null,
    keyOnServer: false,
    protected: true,
    keyConfirmed: false,
  };
  vi.mocked(readBackupStatus).mockResolvedValue({ inside: null, outside });
  const time = async () => {
    await loadActions("2027-01-02");
    return vi.mocked(loadActionCenter).mock.lastCall?.[2]?.offsiteLastAt;
  };
  expect(await time()).toBe(since);
  expect(vi.mocked(loadActionCenter).mock.lastCall?.[2]?.offsiteUnconfirmedSince).toBe(since);
  vi.mocked(readBackupStatus).mockResolvedValue({
    inside: null,
    outside: { ...outside, lastAt, lastName: "example", keyConfirmed: true },
  });
  expect(await time()).toBe(lastAt);
  expect(vi.mocked(loadActionCenter).mock.lastCall?.[2]?.offsiteUnconfirmedSince).toBeUndefined();
  vi.mocked(currentUser).mockResolvedValue({ ...user, role: "accountant" });
  expect(await time()).toBeUndefined();
});
