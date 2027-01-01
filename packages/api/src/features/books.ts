import { settingsOperations } from "../operations/settings";
import { partnerOperations } from "../operations/partners";
import { entryOperations } from "../operations/entries";
import { reportOperations } from "../operations/reports";
import { documentsOperations } from "../operations/documents";
import { payablesOperations } from "../operations/payables";
export const books = [
  settingsOperations,
  partnerOperations,
  entryOperations,
  reportOperations,
  documentsOperations,
  payablesOperations,
] as const;
