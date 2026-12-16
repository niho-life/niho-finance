"use client";

import Link from "next/link";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const content = (
    <main className="space-y-4 p-6">
      <h1 className="text-lg font-bold">画面を表示できませんでした</h1>
      <div className="flex gap-4">
        <button type="button" onClick={reset} className="underline">
          再読み込み
        </button>
        <Link href="/me" className="underline">
          本人の画面へ
        </Link>
      </div>
      {error.digest ? (
        <details>
          <summary>問い合わせ用の情報</summary>
          <p className="break-all">{error.digest}</p>
        </details>
      ) : null}
    </main>
  );
  return content;
}
