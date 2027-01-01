import { attendance } from "./attendance";
import { books } from "./books";
import { externalApi } from "./external-api";

type Feature = Partial<typeof books & typeof attendance>;
export const features: readonly Feature[] = [books, attendance, externalApi];
