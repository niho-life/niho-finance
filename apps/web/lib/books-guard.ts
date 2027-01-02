import { booksEnabled, getPrismaClient } from "@niho-finance/db";
import { notFound } from "next/navigation";

export async function requireBooks() {
  if (!(await booksEnabled(getPrismaClient()))) notFound();
}
