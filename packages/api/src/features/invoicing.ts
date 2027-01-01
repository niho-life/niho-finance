import { settingsOperations } from "../operations/settings";
import { partnerOperations } from "../operations/partners";
import { invoiceOperations } from "../operations/invoices";
import { documentsOperations } from "../operations/documents";
export const invoicing = [
  settingsOperations,
  partnerOperations,
  invoiceOperations,
  documentsOperations,
] as const;
