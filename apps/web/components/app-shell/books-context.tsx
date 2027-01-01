"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { createContext, useContext } from "react";

const BooksContext = createContext(true);

/** Whether the company keeps its books here (使う機能 › 帳簿), for the client components. */
export function BooksProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <BooksContext value={enabled}>{children}</BooksContext>;
}

export function useBooks() {
  return useContext(BooksContext);
}

/** A link into the books: nothing where the company keeps them elsewhere. */
export function BooksLink(props: ComponentProps<typeof Link>) {
  return useBooks() ? <Link {...props} /> : null;
}
