import { getDocumentStorage } from "@/lib/storage";

export async function extraMailFiles(
  files: readonly {
    filename: string;
    document: { storageKey: string; mime: string };
  }[],
) {
  return Promise.all(
    files.map(async ({ filename, document }) => ({
      filename,
      content: Buffer.from(await getDocumentStorage().read(document.storageKey)),
      contentType: document.mime,
    })),
  );
}
