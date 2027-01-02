import type { ScopeResource } from "./scopes";
export const entriesResource = {
  order: 2,
  resource: "entries",
  label: "取引",
  contents: null,
  read: "entries:read",
  write: "entries:write",
} satisfies ScopeResource & { order: number };
export const invoicesResource = {
  order: 3,
  resource: "invoices",
  label: "請求書",
  contents: null,
  read: "invoices:read",
  write: "invoices:write",
} satisfies ScopeResource & { order: number };
export const payablesResource = {
  order: 6,
  resource: "payables",
  label: "支払予定",
  contents: null,
  read: "payables:read",
  write: "payables:write",
} satisfies ScopeResource & { order: number };
export const reportsResource = {
  order: 4,
  resource: "reports",
  label: "試算表",
  contents: "給与に関わる科目の合計も画面と同じ額で読めます。内訳と摘要は出ません。",
  read: "reports:read",
  write: null,
} satisfies ScopeResource & { order: number };
export const settingsResource = {
  order: 0,
  resource: "settings",
  label: "会計の設定",
  contents: "勘定科目・税区分・セグメント・口座・会計期間",
  read: "settings:read",
  write: null,
} satisfies ScopeResource & { order: number };
export const payrollResource = {
  order: 10,
  resource: "payroll",
  label: "給与",
  contents: null,
  read: "payroll:read",
  write: null,
} satisfies ScopeResource & { order: number };
export const documentsResource = {
  order: 5,
  resource: "documents",
  label: "証憑",
  contents: null,
  read: "documents:read",
  write: "documents:write",
} satisfies ScopeResource & { order: number };
export const attendanceResource = {
  order: 7,
  resource: "attendance",
  label: "従業員・勤怠",
  contents: null,
  read: "attendance:read",
  write: "attendance:write",
} satisfies ScopeResource & { order: number };
export const employeesResource = {
  order: 8,
  resource: "employees",
  label: "従業員名簿",
  contents: "書き込みでは、従業員のログインも作ります。",
  read: "employees:read",
  write: "employees:write",
} satisfies ScopeResource & { order: number };
export const expensesResource = {
  order: 9,
  resource: "expenses",
  label: "経費",
  contents: null,
  read: "expenses:read",
  write: null,
} satisfies ScopeResource & { order: number };
export const partnersResource = {
  order: 1,
  resource: "partners",
  label: "取引先",
  contents: null,
  read: "partners:read",
  write: "partners:write",
} satisfies ScopeResource & { order: number };
export const customersResource = {
  order: 11,
  resource: "customers",
  label: "顧客・案件",
  contents: "顧客・連絡先・対応の記録・次の予定・案件",
  read: "customers:read",
  write: "customers:write",
} satisfies ScopeResource & { order: number };
export const dealsResource = {
  order: 12,
  resource: "deals",
  label: "案件の収支",
  contents: "原価に人件費は含みません",
  read: "deals:read",
  write: "deals:write",
} satisfies ScopeResource & { order: number };
export const hoursResource = {
  order: 13,
  resource: "hours",
  label: "工数",
  contents: null,
  read: "hours:read",
  write: "hours:write",
} satisfies ScopeResource & { order: number };
