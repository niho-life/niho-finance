import { ButtonLink } from "@/components/ui/button";

export function TransferButton({
  id,
  payables,
  bonus = false,
}: {
  id: string;
  payables: boolean;
  bonus?: boolean;
}) {
  if (!payables) return null;
  return (
    <ButtonLink
      href={`/payables/transfers?run=${id}${bonus ? "&bonus=1" : ""}`}
      variant="secondary"
      size="sm"
    >
      振込ファイルを作成
    </ButtonLink>
  );
}
