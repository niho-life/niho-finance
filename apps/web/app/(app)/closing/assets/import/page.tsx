import { fixedAssetImportHeader } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { AssetImport } from "./asset-import";

export default async function ImportPage() {
  await authorize("accountant", { registerFirstOwner: false });
  return (
    <>
      <PageHeader
        title="固定資産の一括登録"
        back={{ href: "/closing/assets", label: "固定資産台帳" }}
      />
      <AssetImport header={fixedAssetImportHeader} />
    </>
  );
}
