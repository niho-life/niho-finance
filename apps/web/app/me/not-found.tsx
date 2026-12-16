import Link from "next/link";

export default function NotFound() {
  return (
    <main className="space-y-4 p-6">
      <h1 className="text-lg font-bold">このページは見つかりません</h1>
      <Link className="underline" href="/me">
        本人の画面へ
      </Link>
    </main>
  );
}
