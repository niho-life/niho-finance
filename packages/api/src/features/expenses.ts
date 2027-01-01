import { settingsOperations } from "../operations/settings";
import { partnerOperations } from "../operations/partners";
import { documentsOperations } from "../operations/documents";
import { payablesOperations } from "../operations/payables";
import { expensesOperations } from "../operations/expenses";
export const expenses = [
  settingsOperations,
  partnerOperations,
  documentsOperations,
  payablesOperations,
  expensesOperations,
] as const;
