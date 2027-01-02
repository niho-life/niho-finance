import type { LibraryExportItem } from "@niho-finance/db";
import type { DocumentStorage } from "@niho-finance/storage";
import { exportLibrary as convert } from "@niho-finance/storage/library-export";

/** With the two formats that need the libraries of the screen. */
export function exportLibrary(
  item: LibraryExportItem,
  format: string,
  storage: Pick<DocumentStorage, "read">,
) {
  return convert(item, format, (key) => storage.read(key), {
    pdf: async (input) => (await import("./pdf")).createPdf(input),
    png: async (bytes) => {
      const { default: sharp } = await import("sharp");
      return sharp(bytes, { limitInputPixels: 50_000_000 }).png().toBuffer();
    },
  });
}
