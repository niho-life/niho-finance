// A detail-only notification needs a resource id. Its list is used for batches.
export const notifications = {
  customers: { tasks: "/customers" },
  common: { home: "/me", actions: "/actions", profile: "/me/profile" },
  attendance: {
    attendance: "/me/attendance",
    correction: "/me/attendance/corrections/[id]",
    leave: "/me/leave",
    leaveDetail: "/me/leave/[id]",
  },
  workflow: { list: "/me/requests", detail: "/me/requests/[id]" },
  library: {
    list: "/library",
    detail: "/library/[id]",
    comment: "/library/[id]?comment=[comment]",
  },
  contracts: { list: "/contracts", detail: "/contracts/[id]" },
  expenses: {
    expenses: "/me/expenses",
    expense: "/me/expenses/[id]",
    preapproval: "/me/preapprovals/[id]",
    payment: "/me/payment-requests/[id]",
  },
  invoicing: { issues: "/me/issue-requests", issue: "/me/issue-requests/[id]" },
  payroll: {
    payslips: "/me/payslips",
    payslip: "/me/payslips/[id]",
    terms: "/me/payslips/terms",
    yearEnd: "/me/year-end",
    onboarding: "/me/onboarding",
  },
} as const;

export const workforce = {
  attendance: "/attendance",
  paidLeave: "/leave",
  payroll: "/payroll",
  employees: "/employees",
} as const;

export const navigation = {
  customers: {
    tasks: "/customers",
    list: "/customers/list",
    deals: "/customers/deals",
    stages: "/customers/stages",
  },
  common: { more: "/more", search: "/search", selfService: notifications.common.home },
  attendance: {
    attendance: workforce.attendance,
    leave: workforce.paidLeave,
    employees: workforce.employees,
  },
  expenses: { employees: workforce.employees },
  invoicing: { newInvoice: "/invoices/new" },
  books: { handover: "/settings/handover" },
  payroll: { payroll: workforce.payroll, settings: "/payroll/settings" },
} as const;
