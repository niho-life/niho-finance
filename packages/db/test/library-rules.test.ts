// Requires features: library
import { describe, expect, it } from "vitest";
import {
  libraryNameProblem,
  resolveAccess,
  type AccessSetting,
  type LibraryUser,
} from "../src/library-rules";

const roles = ["owner", "accountant", "employee", "viewer"] as const;
const members = [
  { userId: "employee", canEdit: false },
  { userId: "viewer", canEdit: true },
];
const cases: [AccessSetting | null, string[]][] = [
  [{ read: "customers", edit: "readers", members: [] }, ["edit", "none", "edit", "none"]],
  [null, ["edit", "edit", "edit", "none"]],
  [{ read: "all", edit: "office", members: [] }, ["edit", "edit", "read", "none"]],
  [{ read: "office", edit: "readers", members: [] }, ["edit", "edit", "none", "none"]],
  [{ read: "people", edit: "people", members }, ["edit", "none", "read", "edit"]],
  [{ read: "all", edit: "people", members }, ["edit", "read", "read", "none"]],
  [{ read: "people", edit: "readers", members }, ["edit", "none", "edit", "edit"]],
];

describe("資料の閲覧権限", () => {
  it.each(cases)("設定 %j", (setting, expected) => {
    for (const [i, role] of roles.entries()) {
      const user: LibraryUser = {
        id: role,
        role,
        customers: role === "employee",
        active: true,
        payslipOnly: false,
      };
      expect(resolveAccess(setting, user)).toBe(expected[i]);
      expect(resolveAccess(setting, { ...user, active: false })).toBe("none");
      expect(resolveAccess(setting, { ...user, payslipOnly: true })).toBe("none");
    }
  });
  it("連携先は発行者の役割と個別指定を引き継がない", () => {
    const api: LibraryUser = {
      id: "employee",
      role: "owner",
      active: true,
      payslipOnly: false,
      customers: false,
      apiActor: "integration:example",
    };
    for (const read of ["office", "people", "customers"] as const)
      expect(resolveAccess({ read, edit: "readers", members }, api)).toBe("none");
    expect(
      resolveAccess({ read: "customers", edit: "readers", members }, { ...api, customers: true }),
    ).toBe("edit");
    expect(resolveAccess({ read: "all", edit: "office", members }, api)).toBe("read");
  });
  it("顧客の機能が切でも管理者は閲覧・編集できる", () => {
    const setting: AccessSetting = { read: "customers", edit: "readers", members: [] };
    const user = { id: "a", active: true, payslipOnly: false, customers: false };
    expect(resolveAccess(setting, { ...user, role: "owner" })).toBe("edit");
    expect(resolveAccess(setting, { ...user, role: "employee" })).toBe("none");
  });
  it("名前の長さを文字数で数える", () => {
    expect(libraryNameProblem("𠮷".repeat(200))).toBeNull();
    for (const name of [" ", "a".repeat(201), "a\0b"])
      expect(libraryNameProblem(name)).toBeTruthy();
  });
});
