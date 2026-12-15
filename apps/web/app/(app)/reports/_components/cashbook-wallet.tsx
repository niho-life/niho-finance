"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { AutoSubmitSelect } from "./auto-submit-select";

const KEY = "niho.cashbook.wallet";

export function CashbookWallet({
  selected,
  urls,
  options,
  remember,
}: {
  selected: string;
  urls: Record<string, string>;
  options: { id: string; name: string }[];
  remember: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!remember) return;
    try {
      const saved = window.localStorage.getItem(KEY);
      if (saved && saved !== selected && Object.hasOwn(urls, saved)) {
        router.replace(urls[saved]!);
      }
    } catch {
      // Storage is optional for the selection.
    }
  }, [remember, router, selected, urls]);
  return (
    <AutoSubmitSelect
      name="wallet"
      aria-label="出納帳の口座"
      defaultValue={selected}
      onChange={(event) => {
        try {
          window.localStorage.setItem(KEY, event.currentTarget.value);
        } catch {
          // The form remains usable without storage.
        }
      }}
    >
      {options.map(({ id, name }) => (
        <option value={id} key={id}>
          {name}
        </option>
      ))}
    </AutoSubmitSelect>
  );
}
