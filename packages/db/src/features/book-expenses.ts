import { postSimpleEntryWithDocument } from "../document-expenses";
import { postExpensePayment } from "../expense-schedules";
import { postExpenseWithAssetDecision } from "../fixed-asset-expenses";
import { voidFixedAsset } from "../fixed-assets";
import { cancelExpenseWait, submitExpenseClaimForWait } from "../expense-waits";

export const bookExpenses = {
  postSimpleEntryWithDocument,
  postExpensePayment,
  postExpenseWithAssetDecision,
  voidFixedAsset,
  cancelExpenseWait,
  submitExpenseClaimForWait,
};
