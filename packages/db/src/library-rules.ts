import type { UserRole } from "./users";

export const LIBRARY_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const LIBRARY_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
export const LIBRARY_EDIT_MAX_BYTES = 20 * 1024 * 1024;

export function libraryEditor(name: string): "word" | "excel" | "csv" | "text" | null {
  if (!name.includes(".")) return null;
  switch (name.slice(name.lastIndexOf(".") + 1).toLowerCase()) {
    case "docx":
      return "word";
    case "xlsx":
      return "excel";
    case "csv":
      return "csv";
    case "txt":
    case "md":
    case "markdown":
      return "text";
    default:
      return null;
  }
}

export const LIBRARY_ZIP_MAX_ITEMS = 2000;
export const LIBRARY_ZIP_MAX_BYTES = 1024 ** 3;
export const LIBRARY_MAX_BYTES = 50 * 1024 * 1024;
export const LIBRARY_MAX_DEPTH = 8;
export const LIBRARY_PAGE_SIZE = 50;
export const LIBRARY_KINDS = {
  folder: "フォルダ",
  file: "ファイル",
  link: "リンク",
  doc: "文書",
  sheet: "表",
} as const;
export const LIBRARY_READ_LABELS = {
  all: "全員",
  customers: "顧客を扱う人",
  office: "管理者と経理",
  people: "選んだ人",
} as const;
export const LIBRARY_EDIT_LABELS = {
  readers: "閲覧権限と同じ",
  office: "管理者と経理",
  people: "選んだ人",
} as const;
export type LibraryKind = keyof typeof LIBRARY_KINDS;
export type ReadScope = keyof typeof LIBRARY_READ_LABELS;
export type EditScope = keyof typeof LIBRARY_EDIT_LABELS;
export type AccessSetting = {
  read: ReadScope;
  edit: EditScope;
  members: { userId: string; canEdit: boolean }[];
};
export type SelectableAccess = AccessSetting & { read: Exclude<ReadScope, "customers"> };
export type LibraryUser = {
  apiActor?: string;
  customers: boolean;
  id: string;
  role: UserRole;
  active: boolean;
  payslipOnly: boolean;
};
export type LibraryView = "image" | "pdf" | "text" | null;
export const LIBRARY_FORMATS: readonly {
  extensions: readonly string[];
  mime: string;
  view: LibraryView;
}[] = [
  { extensions: ["pdf"], mime: "application/pdf", view: "pdf" },
  { extensions: ["jpg", "jpeg"], mime: "image/jpeg", view: "image" },
  { extensions: ["png"], mime: "image/png", view: "image" },
  { extensions: ["webp"], mime: "image/webp", view: "image" },
  { extensions: ["heic"], mime: "image/heic", view: "image" },
  { extensions: ["txt"], mime: "text/plain", view: "text" },
  { extensions: ["md", "markdown"], mime: "text/markdown", view: "text" },
  { extensions: ["csv"], mime: "text/csv", view: "text" },
  {
    extensions: ["docx"],
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    view: null,
  },
  {
    extensions: ["xlsx"],
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    view: null,
  },
  {
    extensions: ["pptx"],
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    view: null,
  },
  { extensions: ["doc"], mime: "application/msword", view: null },
  { extensions: ["xls"], mime: "application/vnd.ms-excel", view: null },
  { extensions: ["ppt"], mime: "application/vnd.ms-powerpoint", view: null },
  { extensions: ["zip"], mime: "application/zip", view: null },
];

export function libraryFormat(name: string) {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return name.includes(".")
    ? LIBRARY_FORMATS.find((f) => f.extensions.includes(extension))
    : undefined;
}

export function libraryNameProblem(name: string) {
  if (!name.trim() || [...name].length > 200) return "名前は1〜200字で入力してください";
  if (/[\p{Cc}\p{Cs}]/u.test(name)) return "名前に使えない文字が入っています";
  return null;
}

export function resolveAccess(
  setting: AccessSetting | null,
  user: LibraryUser,
): "none" | "read" | "edit" {
  if (!user.active || user.payslipOnly) return "none";
  if (user.apiActor) {
    if (setting && setting.read !== "all" && !(setting.read === "customers" && user.customers))
      return "none";
    return !setting || setting.edit === "readers" ? "edit" : "read";
  }
  if (user.role === "owner") return "edit";
  const { read, edit, members } = setting ?? { read: "all", edit: "readers", members: [] };
  const member = members.find((m) => m.userId === user.id);
  const office = user.role === "accountant";
  const visible =
    read === "all"
      ? user.role !== "viewer"
      : read === "office"
        ? office
        : read === "customers"
          ? user.customers
          : !!member;
  if (!visible) return "none";
  return edit === "readers" ||
    (edit === "office" && office) ||
    (edit === "people" && member?.canEdit)
    ? "edit"
    : "read";
}
