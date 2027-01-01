import { partnerOperations } from "../operations/partners";
import { documentsOperations } from "../operations/documents";
import { payablesOperations } from "../operations/payables";
import { expensesOperations } from "../operations/expenses";
export const expenses = [
  partnerOperations,
  documentsOperations,
  payablesOperations,
  expensesOperations,
] as const;
