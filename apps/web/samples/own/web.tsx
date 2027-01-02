"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  defineOwnWeb,
  ownApi,
  openPage,
  OwnApiError,
  Button,
  Input,
  FormField,
  Heading,
  Table,
  TableHead,
  Th,
  TableRow,
  Td,
  Notice,
  Empty,
  formatDate,
  formatYenDisplay,
  type CardProps,
} from "#finance/web";
const card = { columns: "7rem 1fr 7rem", mobileColumns: "1fr 1fr" };
const page = { ...card, columns: "7rem 12rem 1fr 7rem" };
type Visit = { id: string; partnerId: string; on: string; memo: string; amount: string | null };
function Visits({ partnerId }: { partnerId?: string }) {
  const [items, setItems] = useState<Visit[]>();
  const [partners, setPartners] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [revision, setRevision] = useState(0);
  // Kept until the visit is registered, so that sending it again never registers it twice.
  const key = useRef(crypto.randomUUID());
  useEffect(() => {
    let active = true;
    if (!partnerId)
      ownApi
        .get<{ id: string; name: string }[]>("/partners")
        .then((data) => {
          if (active) setPartners(data);
        })
        .catch(() => {
          if (active) setError("取引先を読み込めませんでした");
        });
    ownApi
      .get<{ items: Visit[] }>("/visits", partnerId ? { partnerId } : {})
      .then((data) => {
        if (active) setItems(data.items);
      })
      .catch((e) => {
        if (active) setError(e instanceof OwnApiError ? e.message : "表示できませんでした");
      });
    return () => {
      active = false;
    };
  }, [partnerId, revision]);
  const columns = partnerId ? card : page;
  return (
    <div className="space-y-3">
      {!partnerId && (
        <>
          <Heading>訪問登録</Heading>
          <form
            className="grid gap-3 sm:grid-cols-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const input = Object.fromEntries(new FormData(form));
              start(async () => {
                try {
                  await ownApi.post("/visits", input, { key: key.current });
                  key.current = crypto.randomUUID();
                  form.reset();
                  setError("");
                  setRevision((n) => n + 1);
                } catch (e) {
                  setError(e instanceof OwnApiError ? e.message : "登録できませんでした");
                }
              });
            }}
          >
            <FormField required label="取引先" htmlFor="visit-partner">
              <select className="control" name="partnerId" id="visit-partner" required>
                <option value="">選択してください</option>
                {partners.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField required label="訪問日" htmlFor="visit-date">
              <Input name="on" id="visit-date" type="date" required />
            </FormField>
            <FormField required label="記録" htmlFor="visit-memo">
              <Input name="memo" id="visit-memo" required maxLength={500} />
            </FormField>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "登録中" : "登録する"}
            </Button>
          </form>
        </>
      )}
      {error && <Notice>{error}</Notice>}
      {items?.length ? (
        <Table label="訪問の記録">
          <TableHead {...columns}>
            <Th>訪問日</Th>
            {!partnerId && <Th>取引先</Th>}
            <Th>記録</Th>
            <Th align="right">金額（円）</Th>
          </TableHead>
          {items.map((item) => (
            <TableRow key={item.id} {...columns}>
              <Td label="訪問日">{formatDate(item.on)}</Td>
              {!partnerId && (
                <Td>
                  <Button onClick={() => openPage({ to: "partner", id: item.partnerId })}>
                    {partners.find((p) => p.id === item.partnerId)?.name ?? "取引先を開く"}
                  </Button>
                </Td>
              )}
              <Td sm="full" className="break-words">
                {item.memo}
              </Td>
              <Td align="right" label={item.amount === null ? undefined : "円"}>
                {item.amount === null ? "" : formatYenDisplay(BigInt(item.amount))}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        items && <Empty>訪問の記録はありません</Empty>
      )}
    </div>
  );
}
function VisitsPage() {
  return <Visits />;
}
export function VisitCard({ id }: CardProps) {
  return <Visits partnerId={id} />;
}
export default defineOwnWeb({ pages: { "/visits": VisitsPage }, cards: { partner: VisitCard } });
