import { z } from "zod";
import {
  SettingsError,
  type Db,
  type Tx,
  type DealTarget,
  type DocumentDealInput,
  type SaveDealInput,
} from "@niho-finance/db";
import { features as registry } from "@/features";
import { routeOwner } from "@/lib/feature-route";
import { currentUser } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";

function feature() {
  return routeOwner("customers/profit", registry)?.dealProfit;
}
async function visible() {
  const profit = feature();
  if (!profit || !(await loadCompanyFeatures()).dealProfit) return null;
  const user = await currentUser();
  return user.state === "registered" && profit.visible(true, user) ? profit : null;
}
export async function documentDeal(db: Db, input: DocumentDealInput) {
  const profit = await visible();
  return profit ? { ...(await profit.loadDocumentDeal(db, input)), prefix: profit.prefix } : null;
}
export async function DocumentDealPanel(props: DealTarget) {
  const profit = await visible();
  return profit ? profit.DealPanel(props) : null;
}

const selection = z.string().max(64).optional();
export async function saveDocument<T extends { id: string }>(
  db: Db,
  run: (tx: Tx) => Promise<T>,
  kind: SaveDealInput["kind"],
  options: { actor: string },
  value: unknown,
  copy?: unknown,
) {
  const dealId = selection.parse(value);
  const copiedFrom = selection.parse(copy);
  const profit = feature();
  if (dealId !== undefined && !(await visible())) throw new SettingsError("この操作はできません");
  if (!profit || (dealId === undefined && !copiedFrom)) return run(db);
  return profit.saveWithDeal(db, run, { kind, dealId, copiedFrom }, options);
}
