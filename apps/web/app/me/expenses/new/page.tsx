import { SelfServiceHeader } from "@/app/me/header";
import { NewExpenseReportForm } from "../new-report";

export default function NewExpenseReport() {
  return (
    <>
      <SelfServiceHeader title="立替精算を申請" back={{ href: "/me/expenses", label: "申請" }} />
      <NewExpenseReportForm />
    </>
  );
}
