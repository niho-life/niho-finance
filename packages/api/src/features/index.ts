import { books } from "./books";
import { invoicing } from "./invoicing";
import { expenses } from "./expenses";
import { attendance } from "./attendance";
import { payroll } from "./payroll";
export const features = [books, invoicing, expenses, attendance, payroll] as const;
