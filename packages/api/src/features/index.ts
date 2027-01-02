import { books } from "./books";
import { invoicing } from "./invoicing";
import { expenses } from "./expenses";
import { attendance } from "./attendance";
import { payroll } from "./payroll";
import { customers } from "./customers";
import { dealProfit } from "./deal-profit";
import { workflow } from "./workflow";
import { contracts } from "./contracts";
import { hours } from "./hours";
export const features = [
  books,
  invoicing,
  expenses,
  attendance,
  payroll,
  customers,
  dealProfit,
  hours,
  workflow,
  contracts,
] as const;
