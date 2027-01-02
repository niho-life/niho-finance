// Requires features: books payroll
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RecurringTable, type RecurringRow } from "@/app/(app)/settings/recurring/recurring-table";
vi.mock("@/app/(app)/settings/recurring/actions", () => ({
  createRecurringItemAction: vi.fn(),
  updateRecurringItemAction: vi.fn(),
  setRecurringItemActiveAction: vi.fn(),
}));
const item: RecurringRow = {
  id: "rent",
  name: "架空",
  direction: "withdrawal",
  amount: "100",
  frequency: "monthly",
  monthOfYear: null,
  dayOfMonth: 1,
  startDate: "2026-11-01",
  endDate: null,
  walletId: null,
  walletName: null,
  accountId: "pay",
  accountLabel: "5210 給料手当",
  payrollAccount: true,
  transferWalletId: null,
  transferWalletName: null,
  entries: [],
  partnerId: null,
  segmentId: null,
  paidByPayroll: false,
  taxCategoryCode: null,
  note: null,
  isActive: true,
  ended: false,
};
it("給与の科目は既存の行に残し、給与で払う行では重なりを示さない", () => {
  const render = (row: RecurringRow) =>
    renderToStaticMarkup(
      <RecurringTable
        items={[row]}
        showSegments={false}
        accounts={[]}
        wallets={[]}
        segments={[]}
        partners={[]}
        taxOptions={[]}
      />,
    );
  const html = render(item);
  expect(html).toContain("給与と重なる");
  expect(html).toContain('href="/payroll"');
  expect(html.match(/<option value="pay"/g)).toHaveLength(1);
  expect(render({ ...item, paidByPayroll: true })).not.toContain("給与と重なる");
});
