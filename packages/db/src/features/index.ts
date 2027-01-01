import { books } from "./books";
import { payroll } from "./payroll";
import { attendance } from "./attendance";
import type { Feature } from "./types";

export const features: readonly Feature[] = [books, payroll, attendance];
