"use client";

/* eslint-disable @next/next/no-html-link-for-pages -- The root layout may have failed. */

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
        <a href="/" className="underline">
          ホームへ
        </a>
      </div>
      {error.digest ? (
        <details>
          <summary>問い合わせ用の情報</summary>
          <p className="break-all">{error.digest}</p>
        </details>
      ) : null}
    </main>
  );
  return (
    <html lang="ja">
      <body>{content}</body>
    </html>
  );
}
