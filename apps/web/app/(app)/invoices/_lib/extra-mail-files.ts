import { getDocumentStorage } from "@niho-finance/storage";

export interface ExtraMailFile {
  filename: string;
  document: { storageKey: string; mime: string };
}

export interface ScheduledDelivery {
  id: string;
  files: ExtraMailFile[];
}

export async function extraMailFiles(files: readonly ExtraMailFile[]) {
  return Promise.all(
    files.map(async ({ filename, document }) => ({
      filename,
      content: Buffer.from(await getDocumentStorage().read(document.storageKey)),
      contentType: document.mime,
    })),
  );
}
