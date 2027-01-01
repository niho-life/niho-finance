import { employeeOperations } from "../operations/employees";
import { payrollOperations } from "../operations/payroll";
export const payroll = [employeeOperations, payrollOperations] as const;
