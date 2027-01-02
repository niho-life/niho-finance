export const WORKFLOW_FIELD_KINDS = [
  "text",
  "longText",
  "number",
  "amount",
  "date",
  "select",
  "check",
] as const;

export type WorkflowFieldKind = (typeof WORKFLOW_FIELD_KINDS)[number];
export const WORKFLOW_FIELD_LABELS: Record<WorkflowFieldKind, string> = {
  text: "文字",
  longText: "長い文",
  number: "数",
  amount: "金額",
  date: "日付",
  select: "選択",
  check: "チェック",
};

export type WorkflowField = {
  key: string;
  label: string;
  kind: WorkflowFieldKind;
  required: boolean;
  options: string[];
  unit: string;
};

export type WorkflowStepRule = {
  approver: "manager" | "default" | "user";
  userId: string | null;
  minAmount: string | null;
};

export type WorkflowFormInput = {
  name: string;
  description: string;
  fields: WorkflowField[];
  steps: WorkflowStepRule[];
  attachment: "none" | "optional" | "required";
  accountantVisible: boolean;
};

function field(
  key: string,
  label: string,
  kind: WorkflowFieldKind = "text",
  unit = "",
  options: string[] = [],
): WorkflowField {
  return { key, label, kind, unit, options, required: true };
}

function template(
  key: string,
  name: string,
  fields: WorkflowField[],
  steps: WorkflowStepRule[] = [{ approver: "manager", userId: null, minAmount: null }],
) {
  return {
    key,
    input: {
      name,
      fields,
      steps,
      description: "",
      attachment: "optional" as const,
      accountantVisible: false,
    },
  };
}

export const WORKFLOW_TEMPLATES: readonly { key: string; input: WorkflowFormInput }[] = [
  template(
    "approval",
    "稟議書",
    [
      field("purpose", "目的", "longText"),
      field("amount", "金額", "amount"),
      field("date", "希望日", "date"),
      field("reason", "効果・理由", "longText"),
    ],
    [
      { approver: "manager", userId: null, minAmount: null },
      { approver: "default", userId: null, minAmount: "100000" },
    ],
  ),
  template("travel", "出張申請", [
    field("place", "行き先"),
    field("start", "始まり", "date"),
    field("end", "終わり", "date"),
    field("purpose", "目的", "longText"),
    field("amount", "金額", "amount"),
  ]),
  template("equipment", "備品の購入", [
    field("item", "品名"),
    field("quantity", "数", "number", "個"),
    field("amount", "金額", "amount"),
    field("reason", "理由", "longText"),
  ]),
  template("remote", "在宅勤務", [
    field("date", "勤務日", "date"),
    field("place", "場所"),
    field("contact", "連絡先"),
  ]),
  template(
    "profile",
    "登録情報の変更",
    [
      field("item", "変わる項目", "select", "", ["住所", "氏名", "家族", "通勤", "その他"]),
      field("date", "変わる日", "date"),
      field("content", "新しい内容", "longText"),
    ],
    [{ approver: "default", userId: null, minAmount: null }],
  ),
];

export function workflowAmount(text: string): bigint | null {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) || text.length > 25) return null;
  const value = BigInt(text.replaceAll(",", ""));
  return value <= 9223372036854775807n ? value : null;
}
