import { loadCarriedTrades, SettingsError } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { CarriedTrades } from "./form";

export const metadata = { title: "売掛金・買掛金の引き継ぎ" };

export default async function Page() {
  const [prisma, user] = await Promise.all([db(), currentUser()]);
  const content = await loadCarriedTrades(prisma)
    .then((view) => (
      <CarriedTrades
        view={view}
        readOnly={user.state === "unregistered" || user.role !== "owner"}
      />
    ))
    .catch((error) => {
      if (!(error instanceof SettingsError)) throw error;
      return <p role="alert">{error.message}</p>;
    });
  return (
    <>
      <PageHeader
        title={metadata.title}
        back={{ href: "/settings/fiscal-years", label: "会計期間" }}
      />
      {content}
    </>
  );
}
