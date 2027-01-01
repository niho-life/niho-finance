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
async function request<T>(path: string, init: RequestInit, input?: unknown): Promise<T> {
  try {
    if (!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*(?:\?.*)?$/.test(path)) throw new Error();
    const response = await fetch(`/api/own/${path.slice(1)}`, {
      ...init,
      ...(init.method === "POST" ? { body: JSON.stringify(input) } : {}),
      cache: "no-store",
      redirect: "error",
    });
    const json = (await response.json()) as unknown;
    if (response.ok) return json as T;
    if (
      response.headers.get("content-type")?.startsWith("application/problem+json") &&
      json &&
      typeof json === "object" &&
      "detail" in json &&
      typeof json.detail === "string"
    )
      throw new OwnApiError(json.detail);
  } catch (e) {
    if (e instanceof OwnApiError) throw e;
  }
  throw new OwnApiError("処理できませんでした。時間をおいてもう一度試してください");
}
export const ownApi = {
  get<T>(path: string, query: Record<string, string> = {}) {
    const search = new URLSearchParams(query).toString();
    return request<T>(path + (search ? "?" + search : ""), { method: "GET" });
  },
  post<T>(path: string, input: unknown, options?: { key: string }) {
    return request<T>(
      path,
      {
        method: "POST",

        headers: {
          "content-type": "application/json",
          ...(options?.key ? { "Idempotency-Key": options.key } : {}),
        },
      },
      input,
    );
  },
};
