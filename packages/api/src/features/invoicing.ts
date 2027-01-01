import { partnerOperations } from "../operations/partners";
import { invoiceOperations } from "../operations/invoices";
import { documentsOperations } from "../operations/documents";
export const invoicing = [partnerOperations, invoiceOperations, documentsOperations] as const;
