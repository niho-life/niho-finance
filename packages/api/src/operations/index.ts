import type { OperationGroup } from "../operation";
import { changeOperations } from "./changes";
import { entryOperations } from "./entries";
import { invoiceOperations } from "./invoices";
import { reportOperations } from "./reports";
import { partnerOperations } from "./partners";
import { settingsOperations } from "./settings";

/** Every operation there is. The API, its document and the permissions are made from this list. */
export const OPERATION_GROUPS: readonly OperationGroup[] = [
  settingsOperations,
  partnerOperations,
  entryOperations,
  invoiceOperations,
  reportOperations,
  changeOperations,
];
