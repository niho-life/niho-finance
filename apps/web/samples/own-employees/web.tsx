"use client";
import { defineOwnWeb, Empty, Notice, ownApi } from "#finance/web";
import { useEffect, useState } from "react";

function Closings() {
  const [months, setMonths] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    ownApi
      .get<{ items: { month: string }[] }>("/closings")
      .then(({ items }) => setMonths(items.map((row) => row.month)))
      .catch(() => setFailed(true));
  }, []);
  if (failed) return <Notice>締め履歴を読み込めませんでした</Notice>;
  if (!months) return <Empty>読み込み中</Empty>;
  if (!months.length) return <Empty>締め履歴はありません</Empty>;
  return (
    <ul>
      {months.map((month, index) => (
        <li key={index}>{month} 締め済み</li>
      ))}
    </ul>
  );
}

export default defineOwnWeb({ pages: { "/closings": Closings } });
