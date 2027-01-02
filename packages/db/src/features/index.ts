import { books } from "./books";
import { payroll } from "./payroll";
import { attendance } from "./attendance";
import { expenses } from "./expenses";
import { workflow } from "./workflow";
import { calendar } from "./calendar";
import { ai } from "./ai";
import { contracts } from "./contracts";
import { library } from "./library";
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
  library,
  calendar,
  ai,
  payroll,
  attendance,
  journalExport,
];
