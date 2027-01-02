import { books } from "./books";
import { invoicing } from "./invoicing";
import { expenses } from "./expenses";
import { attendance } from "./attendance";
import { payroll } from "./payroll";
import { dealProfit } from "./deal-profit";
import { workflow } from "./workflow";
import { calendar } from "./calendar";
import { contracts } from "./contracts";
import { library } from "./library";
import { hours } from "./hours";
export const features = [
  books,
  invoicing,
  expenses,
  attendance,
  payroll,
  dealProfit,
  hours,
  workflow,
  contracts,
  library,
  calendar,
] as const;
