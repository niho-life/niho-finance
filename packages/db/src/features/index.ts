import { books } from "./books";
import { payroll } from "./payroll";
import { attendance } from "./attendance";
import { expenses } from "./expenses";
import { workflow } from "./workflow";
import { calendar } from "./calendar";
import { contracts } from "./contracts";
import { hours } from "./hours";
import { dealProfit } from "./deal-profit";
import { customers } from "./customers";
import { invoicing } from "./invoicing";
import { journalExport } from "./journal-export";
import type { Feature } from "./types";

export const features: readonly Feature[] = [
  books,
  invoicing,
  customers,
  dealProfit,
  hours,
  expenses,
  workflow,
  contracts,
  calendar,
  payroll,
  attendance,
  journalExport,
];
