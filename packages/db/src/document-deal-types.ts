import type { OrderQuantity } from "@niho-finance/ledger";
import type { Db } from "./audit";
import type { Tx } from "./transaction";
import type { ActorOptions } from "./actor-types";

export type DealTarget = { kind: "invoice" | "recurring" | "journal"; id: string };
export type DocumentRef = { kind: "invoice" | "recurring"; id: string };
export type DocumentDealInput =
  | DocumentRef
  | { from: string }
  | { copy: string }
  | { dealId: string }
  | { customerId: string }
  | { orders: true }
  | Record<string, never>;
export type SaveDealInput = {
  kind: DealTarget["kind"];
  dealId?: string;
  copiedFrom?: string;
  purchaseOrderId?: string;
};
export type DocumentDealOption = {
  id: string;
  title: string;
  customer: string;
  partnerId: string | null;
};
export type DocumentOrder = {
  id: string;
  title: string;
  remaining: bigint;
  partnerId: string | null;
  dealIds: (string | null)[];
};
export type DocumentDeal = {
  orders?: DocumentOrder[];
  options: DocumentDealOption[];
  value: string;
  inherited: { source: string; deals: string[] } | null;
  split: DocumentDealOption[] | null;
  title?: string;
  partnerId?: string | null;
};

export type ReadOrderInput = (
  db: Db,
  id: string,
  type: "invoice" | "delivery",
) => Promise<{
  title: string;
  partnerId: string | null;
  dealId: string;
  pricesIncludeTax: boolean;
  revenueDate: string;
  quantities: OrderQuantity[];
  lines: {
    kind: "text" | "amount";
    name: string;
    date: string;
    quantity: string;
    unit: string;
    unitPrice: string;
    taxCategoryCode: string;
    orderLineId?: string;
  }[];
} | null>;
export type ReadDocumentDeal = (db: Db, input: DocumentDealInput) => Promise<DocumentDeal>;
export type SaveWithDeal = <T extends { id: string }>(
  db: Db,
  run: (tx: Tx) => Promise<T>,
  input: SaveDealInput,
  options: ActorOptions,
) => Promise<T>;
