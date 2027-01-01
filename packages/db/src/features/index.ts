import { books } from "./books";
import { payroll } from "./payroll";
import { attendance } from "./attendance";
import { expenses } from "./expenses";
import { customers } from "./customers";
import { invoicing } from "./invoicing";
import { journalExport } from "./journal-export";
import type { Feature } from "./types";

export const features: readonly Feature[] = [
  books,
  invoicing,
  customers,
  expenses,
  payroll,
  attendance,
  journalExport,
];
