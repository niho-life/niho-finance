"use client";
import type { ComponentType, ReactNode } from "react";
import type { UserRole } from "./server";
export { Button } from "@/components/ui/button";
export { Input, FormField } from "@/components/ui/form";
export { Table, TableHead, Th, TableRow, Td } from "@/components/ui/table";
export { formatDate, formatYenDisplay } from "../format";
export type User = { id: string; name: string | null; role: UserRole; employeeId: string | null };
export type PageProps = {
  path: string[];
  search: Record<string, string | string[] | undefined>;
  user: User;
};
export type CardProps = { id: string; user: User };
export function defineOwnWeb<
  const P extends Record<string, ComponentType<PageProps>> = Record<never, never>,
  const C extends Record<string, ComponentType<CardProps>> = Record<never, never>,
>(web: { pages?: P; cards?: C }) {
  return { pages: web.pages ?? {}, cards: web.cards ?? {} } as { pages: P; cards: C };
}
export function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-[15px] font-bold">{children}</h2>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-danger">
      {children}
    </p>
  );
}
export class OwnApiError extends Error {}
export type Destination = { to: "partner" | "invoice" | "payable" | "entry" | "own"; id: string };
type Reply = { status: number; body: unknown };
let channel: MessagePort | undefined;
let sequence = 0;
let running = 0;
const waiting: (() => void)[] = [];
const pending = new Map<number, (result: Reply) => void>();

export function connectFrame(port: MessagePort) {
  channel = port;
  port.onmessage = ({ data }: MessageEvent<Reply & { number: number }>) => {
    pending.get(data.number)?.(data);
    pending.delete(data.number);
  };
}
async function send(message: { path: string; method: string; input?: unknown; key?: string }) {
  if (!channel) throw new Error();
  if (waiting.length >= 50) throw new Error();
  if (running === 4) await new Promise<void>((next) => waiting.push(next));
  else running++;
  try {
    const number = ++sequence;
    const data = JSON.stringify({ type: "api", number, ...message });
    return await new Promise<Reply>((resolve) => {
      pending.set(number, resolve);
      channel!.postMessage(data);
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
export function openPage(page: Destination) {
  channel?.postMessage(JSON.stringify({ type: "open", ...page }));
}
async function request<T>(
  path: string,
  method: "GET" | "POST",
  input?: unknown,
  key?: string,
): Promise<T> {
  try {
    const { status, body } = await send({ path, method, input, key });
    if (status >= 200 && status < 300) return body as T;
    if (body && typeof body === "object" && "detail" in body && typeof body.detail === "string")
      throw new OwnApiError(body.detail);
  } catch (e) {
    if (e instanceof OwnApiError) throw e;
  }
  throw new OwnApiError("処理できませんでした。時間をおいてもう一度試してください");
}
export const ownApi = {
  get<T>(path: string, query: Record<string, string> = {}) {
    const search = new URLSearchParams(query).toString();
    return request<T>(path + (search ? "?" + search : ""), "GET");
  },
  post<T>(path: string, input: unknown, options: { key: string }) {
    return request<T>(path, "POST", input, options.key);
  },
};
