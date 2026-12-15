"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SALE_SEND_LIMIT } from "@/lib/sales-query";

export function SendSelection({ list, children }: { list: string; children: ReactNode }) {
  const [count, setCount] = useState(0);
  return (
    <form
      action="/sales/send"
      onChange={(event) => setCount(new FormData(event.currentTarget).getAll("id").length)}
    >
      <input type="hidden" name="list" value={list} />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={count === 0 || count > SALE_SEND_LIMIT}
        >
          選んだ書類の送付内容を確認
        </Button>
        <span aria-live="polite" className="text-sm text-muted">
          {count} 件を選択（最大 {SALE_SEND_LIMIT} 件）
        </span>
      </div>
      {children}
    </form>
  );
}
