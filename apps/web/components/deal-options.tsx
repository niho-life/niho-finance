import type { DocumentDeal } from "@niho-finance/db";

export function DealOptions({
  options,
  partnerId,
}: {
  options: DocumentDeal["options"];
  partnerId: string | null;
}) {
  const same = options.filter((d) => partnerId && d.partnerId === partnerId);
  const other = options.filter((d) => !partnerId || d.partnerId !== partnerId);
  const groups: [string, DocumentDeal["options"]][] = [
    ["この取引先の案件", same],
    ["ほかの案件", other],
  ];
  return (
    <>
      {groups.map(
        ([label, items]) =>
          items.length > 0 && (
            <optgroup label={label} key={label}>
              {items.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.customer} {d.title}
                </option>
              ))}
            </optgroup>
          ),
      )}
    </>
  );
}
