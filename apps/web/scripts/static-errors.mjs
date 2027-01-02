import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Next.js が事前生成する障害時の文書には要求ごとの nonce を渡せない。
const html = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>画面を表示できませんでした</title>
</head>
<body>
  <main>
    <h1>画面を表示できませんでした</h1>
    <p>しばらくしてから、もう一度開いてください。</p>
    <a href="/">ホームへ</a>
  </main>
</body>
</html>`;

for (const root of [".next", ".next/standalone/apps/web/.next"]) {
  for (const file of ["server/app/_global-error.html", "server/pages/500.html"]) {
    const path = join(root, file);
    if (existsSync(path)) writeFileSync(path, html);
  }
}
