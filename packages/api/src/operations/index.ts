import type { OperationGroup } from "../operation";
import { documentsOperations } from "./documents";
import { payablesOperations } from "./payables";
import { employeeOperations } from "./employees";
import { attendanceOperations } from "./attendance";
import { expensesOperations } from "./expenses";
import { payrollOperations } from "./payroll";
import { changeOperations } from "./changes";
import { entryOperations } from "./entries";
import { invoiceOperations } from "./invoices";
import { reportOperations } from "./reports";
import { partnerOperations } from "./partners";
import { settingsOperations } from "./settings";

/** Every operation there is. The API, its document and the permissions are made from this list. */
const groups = [
  settingsOperations,
  partnerOperations,
  entryOperations,
  invoiceOperations,
  reportOperations,
  documentsOperations,
  payablesOperations,
  attendanceOperations,
  employeeOperations,
  expensesOperations,
  payrollOperations,
  changeOperations,
] as const satisfies readonly OperationGroup[];
export const OPERATION_GROUPS: readonly OperationGroup[] = groups;
export type DeclaredOperation = Exclude<
  (typeof groups)[number]["operations"][number],
  { scope: null }
>;
