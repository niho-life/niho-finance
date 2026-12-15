import { getDocumentSplitContext } from "@niho-finance/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PDFDocument } from "pdf-lib";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { MAX_PREVIEW_PAGES } from "@/lib/documents/split";
import { getDocumentStorage } from "@/lib/storage";
import { SplitEditor } from "./split-editor";

export const metadata: Metadata = { title: "証憑を分ける" };

export default async function DocumentSplitPage({ params }: PageProps<"/documents/[id]/split">) {
  await authorize("accountant", { registerFirstOwner: false });
  const { id } = await params;
  const source = await getDocumentSplitContext(await db(), id);
  if (!source) notFound();
  let pages: number | null = null;
  if (source.canSplit && source.mime === "application/pdf") {
    try {
      const pdf = await PDFDocument.load(await getDocumentStorage().read(source.storageKey));
      pages = pdf.getPageCount();
    } catch {
      pages = 0;
    }
  }
  return (
    <>
      <PageHeader
        title="証憑を分ける"
        meta={source.originalName ?? undefined}
        back={{ href: `/books/evidence/${id}`, label: "証憑の詳細" }}
      />
      {source.canSplit && (pages === null || (pages > 1 && pages <= MAX_PREVIEW_PAGES)) ? (
        <SplitEditor id={id} pages={pages} initial={source.suggestion} />
      ) : (
        <EmptyState
          title="この証憑は分割できません"
          description={
            pages !== null && pages > MAX_PREVIEW_PAGES
              ? `${MAX_PREVIEW_PAGES} ページ以内の PDF を開いてください`
              : pages === 1
                ? "ページが 1 枚の PDF です"
                : "未記録の写真または複数ページの PDF を確かめてください"
          }
        />
      )}
    </>
  );
}
