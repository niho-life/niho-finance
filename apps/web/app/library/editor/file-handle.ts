import type { OfficeEdit } from "@niho-finance/office/types";

/** What the page asks of the editor of a file (40-library §10). */
export interface FileHandle {
  /** What was written; null when it is as it was. */
  read: () => OfficeEdit | null;
  /** Puts what is on the screen on the clipboard. */
  copy: () => Promise<void>;
}

/** An editor and the same thing to read: only `editable` changes between the two. */
export interface FileEditorProps {
  name: string;
  editable: boolean;
  handle: React.Ref<FileHandle>;
  onChange: () => void;
}
