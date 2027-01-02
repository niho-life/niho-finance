import type { Metadata } from "next";
import { LibraryFolderPage } from "./folder-page";

export const metadata: Metadata = { title: "資料" };

export default function LibraryPage({ searchParams }: PageProps<"/library">) {
  return <LibraryFolderPage folderId={null} searchParams={searchParams} />;
}
