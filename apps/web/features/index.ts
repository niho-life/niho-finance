import { attendance } from "./attendance";
import { books } from "./books";

type Feature = Partial<typeof books & typeof attendance>;
export const features: readonly Feature[] = [books, attendance];
