import type { LibraryDoc, LibrarySheet } from "@niho-finance/db/library-body";

export type LibraryContent = LibraryDoc | LibrarySheet;

/** What the page asks of the editor of a document or a sheet. */
export interface BodyHandle {
  /** What is on the screen now. */
  read: () => LibraryContent;
  /** Puts it on the clipboard, for the person who can no longer save it. */
  copy: () => Promise<void>;
}
