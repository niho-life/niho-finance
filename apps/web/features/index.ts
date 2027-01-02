import { attendance } from "./attendance";
import { books } from "./books";
import { workflow } from "./workflow";
import { calendar } from "./calendar";
import { ai } from "./ai";
import { contracts } from "./contracts";
import { library } from "./library";
import { hours } from "./hours";
import { dealProfit } from "./deal-profit";
import { customers } from "./customers";
import { expenses } from "./expenses";
import { invoicing } from "./invoicing";
import { payroll } from "./payroll";
import { journalExport } from "./journal-export";
import type { Feature } from "./types";
export const features: readonly Feature[] = [
  invoicing,
  customers,
  dealProfit,
  hours,
  expenses,
  workflow,
  contracts,
  library,
  calendar,
  ai,
  attendance,
  payroll,
  books,
  journalExport,
];
