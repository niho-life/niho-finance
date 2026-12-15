import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";

export interface ExportContent {
  name: string;
  format: string;
  encoding?: string;
  contents: string;
  path?: string;
}

const COLUMNS = {
  columns: "minmax(9rem,1.2fr) minmax(4rem,.6fr) minmax(6rem,.8fr) minmax(8rem,1.4fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

export function ExportContents({ label, entries }: { label: string; entries: ExportContent[] }) {
  return (
    <Table label={label}>
      <TableHead {...COLUMNS}>
        <Th>種類</Th>
        <Th>形式</Th>
        <Th>文字コード</Th>
        <Th>中身</Th>
      </TableHead>
      {entries.map(({ name, format, encoding, contents, path }) => (
        <TableRow key={path ?? name} {...COLUMNS}>
          <Td className="break-words font-bold">
            {name}
            {path ? (
              <code className="block break-all text-[11px] font-normal text-muted">{path}</code>
            ) : null}
          </Td>
          <Td className="text-[13px]">{format}</Td>
          <Td sm="full" label="文字コード" className="text-[13px] text-muted">
            {encoding ?? "—"}
          </Td>
          <Td sm="full" className="text-[13px] text-muted">
            {contents}
          </Td>
        </TableRow>
      ))}
    </Table>
  );
}
