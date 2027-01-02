# 画面の応答に共通のヘッダーを付ける

- 状態: 決定（`script-src` を制限しない部分は、[守りの 4 つの壁](2027-01-02-security-walls.md)で改める。[#688](https://github.com/niho-life/niho-office/issues/688) で作る）
- 関連: [脆弱性診断](../ops/security-review.md)、[技術構成 §3.2](../design/06-architecture.md)

## 状況

画面は IAP の内側にあり、ファイルを返すルートは個別に `nosniff` と `no-store` を付けている。埋め込みの制限や参照元の扱いなど、画面全体に共通するヘッダーの方針は決めていなかった。

## 決定

`apps/web/next.config.ts` の 1 か所で、すべての応答に次を付ける。

| ヘッダー | 値 | 理由 |
| --- | --- | --- |
| `Content-Security-Policy` | `base-uri 'self'; frame-ancestors 'self'` | 証憑と請求書の PDF を同じサイトの iframe で表示するため、`none` ではなく `self` |
| `X-Frame-Options` | `SAMEORIGIN` | `frame-ancestors` と同じ制限を、対応しないブラウザにも効かせる |
| `X-Content-Type-Options` | `nosniff` | 宣言と違う形式として解釈させない |
| `Referrer-Policy` | `same-origin` | ほかのサイトに画面の URL を渡さない。`no-referrer` は `Origin` が `null` になり、Server Actions が断るので使わない |
| `Permissions-Policy` | カメラ・位置情報・マイクを無効 | 画面で使っていない |
| `Strict-Transport-Security` | `max-age=31536000` | 会社のほかのサブドメインに影響させないため、`includeSubDomains` は付けない |

## 影響

- `script-src` は制限しない。Next.js のインラインスクリプトに nonce を渡すには全ページの描画の変更が要り、いまの規模と IAP の内側という前提に見合わない。外部のスクリプトや、利用者の入力を HTML として表示する機能を足すときに見直す。
- カメラや位置情報を画面で使うとき、別のサイトに画面を埋め込むときは、この設定も変える。
