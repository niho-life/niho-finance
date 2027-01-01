import { attendanceOperations } from "../operations/attendance";
import { employeeOperations } from "../operations/employees";
export const attendance = [attendanceOperations, employeeOperations] as const;
