import { saveElectronicBooksNotice } from "@niho-finance/db";
import { formInput } from "@/lib/action-result";
import { write, prisma, by, nothing } from "./write";

export function recordNotice(formData: FormData) {
  return write(
    async () => saveElectronicBooksNotice(prisma(), formInput(formData), await by()),
    nothing,
  );
}
