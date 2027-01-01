import { attendance } from "./attendance";
import { books } from "./books";
import { expenses } from "./expenses";
import { invoicing } from "./invoicing";
import { payroll } from "./payroll";
import { journalExport } from "./journal-export";
import type { Feature } from "./types";
export const features: readonly Feature[] = [
  invoicing,
  expenses,
  attendance,
  payroll,
  books,
  journalExport,
];
