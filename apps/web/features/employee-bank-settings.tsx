"use client";

import { ProfileChangeFields } from "@/app/me/profile/change-fields";
import { changeEmployeeBankAction, searchEmployeeBankAction } from "./employee-bank-actions";

export function EmployeeBankSettings({ employeeId }: { employeeId: string }) {
  return (
    <ProfileChangeFields
      save={(form) => changeEmployeeBankAction(employeeId, form)}
      searchBank={searchEmployeeBankAction}
      bankOnly
    />
  );
}
