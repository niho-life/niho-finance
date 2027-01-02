import { assetReturn } from "../_lib/return";
import { fixedAssetImportHeader } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { AssetImport } from "./asset-import";

export default async function ImportPage({ searchParams }: PageProps<"/closing/assets/import">) {
  const { back } = assetReturn((await searchParams).from);
  await authorize("accountant", { registerFirstOwner: false });
  return (
    <>
      <PageHeader title="固定資産の一括登録" back={back} />
      <AssetImport returnHref={back.href} header={fixedAssetImportHeader} />
    </>
  );
}
