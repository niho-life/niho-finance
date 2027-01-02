import { notFound } from "next/navigation";
import { features } from "@/features";
export const metadata = { title: "入金明細の照合" };

export default function ApplyDeposit(props: PageProps<"/invoices/apply">) {
  const Page = features.find((feature) => feature.ApplyDeposit)?.ApplyDeposit;
  if (!Page) notFound();
  return <Page {...props} />;
}
