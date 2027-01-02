import { z } from "zod";
import { aiId, aiList, aiMissing, aiSearch, aiTool, aiUrl, type AiContext } from "../ai-tools";
import { listLibrary, type LibraryRow } from "../library";
import { libraryExportItem } from "../library-export";
import { docText, sheetText } from "../library-body";

function info(
  ctx: AiContext,
  row: Pick<LibraryRow, "id" | "name" | "kind"> & {
    byteSize?: number | null;
    mime?: string | null;
  },
) {
  return {
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    byteSize: row.byteSize,
    url: aiUrl(ctx, "/library/" + encodeURIComponent(row.id)),
  };
}
export const aiLibrary = [
  aiTool({
    name: "search_library",
    title: "資料検索",
    description: "見られる資料を名前と本文で探します。",
    area: "library",
    allowed: (_, e) => e.library,
    input: z.strictObject({ q: aiSearch, folderId: aiId.optional() }),
    async run(db, ctx, { q, folderId }) {
      const result = await listLibrary(db, ctx.user, {
        q,
        folderId: folderId ?? null,
        within: true,
        sort: "updated",
        page: 1,
      });
      if (!result) return aiMissing();
      return aiList(
        ctx,
        "/library",
        result.rows.map((r) => ({ id: r.id, ...info(ctx, r) })),
        undefined,
        result.total,
      );
    },
  }),
  aiTool({
    name: "get_library_item",
    title: "資料の閲覧",
    description: "文書と表の本文を読みます。続きは offset を指定します。",
    area: "library",
    allowed: (_, e) => e.library,
    input: z.strictObject({ id: aiId, offset: z.int().nonnegative().optional() }),
    async run(db, ctx, { id, offset = 0 }) {
      const record = await libraryExportItem(db, ctx.user, id);
      if (!record) return aiMissing();
      const { url, ...item } = info(ctx, record);
      if (record.kind !== "doc" && record.kind !== "sheet")
        return { item, url, count: 1, more: false };
      const content =
        record.kind === "doc" ? docText(record.body, true) : sheetText(record.body, true);
      // Count escaped characters too, keeping each page within the JSON budget.
      let end = offset,
        size = JSON.stringify({ item, url }).length + 100;
      for (const char of content.slice(offset)) {
        size += JSON.stringify(char).length - 2;
        if (size > 100000) break;
        end += char.length;
      }
      const text = content.slice(offset, end);
      const more = end < content.length;
      return {
        item: { ...item, id, text: { content: text } },
        url,
        count: 1,
        more,
        ...(more ? { offset: end } : {}),
      };
    },
  }),
];
