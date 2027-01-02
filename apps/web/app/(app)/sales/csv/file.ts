import { DOCUMENT_CSV_MAX_BYTES, SettingsError } from "@niho-finance/db";
export async function readCsvFile(form: FormData) {
  const file = form.get("file");
  if (!(file instanceof File) || file.size > DOCUMENT_CSV_MAX_BYTES || !/\.csv$/i.test(file.name)) {
    throw new SettingsError("512 KB 以下の CSV を選んでください");
  }
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    filename: file.name.slice(-200),
  };
}
