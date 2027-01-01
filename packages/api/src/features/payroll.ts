import { settingsOperations } from "../operations/settings";
import { employeeOperations } from "../operations/employees";
import { payrollOperations } from "../operations/payroll";
export const payroll = [settingsOperations, employeeOperations, payrollOperations] as const;
