import { loadCarriedTrades, loadHandover, SettingsError } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { CarriedTrades } from "./form";

export const metadata = { title: "売掛金・買掛金の引き継ぎ" };

async function Content() {
  const [prisma, user] = await Promise.all([db(), currentUser()]);
  const facts = (await loadHandover(prisma, { payroll: false }))?.facts;
  const readOnly = user.state === "unregistered" || user.role !== "owner";
  if (facts && !facts.founding && !facts.hasOpening) {
    return (
      <EmptyState
        title="先に開始残高を登録してください"
        action={
          readOnly ? undefined : (
            <ButtonLink href="/settings/fiscal-years/opening" variant="primary">
              開始残高を登録する
            </ButtonLink>
          )
        }
      />
    );
  }
  return loadCarriedTrades(prisma)
    .then((view) => <CarriedTrades view={view} readOnly={readOnly} />)
    .catch((error: unknown) => {
      if (!(error instanceof SettingsError)) throw error;
      return <p role="alert">{error.message}</p>;
    });
}

export default async function Page() {
  return (
    <>
      <PageHeader title={metadata.title} back={{ href: "/settings/handover", label: "引き継ぎ" }} />
      {await Content()}
    </>
  );
}
