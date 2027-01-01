export const PAYABLE_AUDIT_ACTIONS = [
  "payable.register",
  "payable.update",
  "payable.pay",
  "payable.cancel_payment",
  "payable.cancel",
] as const;
export type PayableAuditAction = (typeof PAYABLE_AUDIT_ACTIONS)[number];

/** The audit log of a payable (entity `payable`, the document's ID). */
export const PAYABLE_AUDIT_ACTION_LABELS: Readonly<Record<PayableAuditAction, string>> = {
  "payable.register": "未払の登録",
  "payable.update": "期日・支払元の変更",
  "payable.pay": "支払の登録",
  "payable.cancel_payment": "支払の取消",
  "payable.cancel": "登録の取消",
};
