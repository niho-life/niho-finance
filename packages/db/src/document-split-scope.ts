import type { Prisma } from "./prisma";

export const ACTIVE_SPLIT_CHILD = { status: { not: "voided" } } satisfies Prisma.DocumentWhereInput;

export const DOCUMENT_LEAF = {
  splitChildren: { none: ACTIVE_SPLIT_CHILD },
} satisfies Prisma.DocumentWhereInput;

export const DOCUMENT_ARCHIVE_SCOPE = {
  ...DOCUMENT_LEAF,
  NOT: [
    { emailAttachments: { some: {}, every: { disposition: "other" } } },
    { status: "voided", splitParentId: { not: null } },
  ],
} satisfies Prisma.DocumentWhereInput;
