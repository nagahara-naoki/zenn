---
title: "ContextとMiddlewareの仕組み"
---

認証チェック、アクセスログ、リクエスト ID の付与といった横断的な処理をすべての Handler に書き散らすと、保守が一気に苦しくなります。Hono ではこれらを Middleware として切り出し、Context（`c`）経由で Handler へ安全に値を受け渡します。

## Middlewareのオニオンモデル

Hono の Middleware は `await next()` を境に、前処理（リクエスト側）と後処理（レスポンス側）を玉ねぎの層のように包み込む構造で動きます。

```mermaid
sequenceDiagram
  participant Client
  participant M1 as Middleware 1 (logger / timing)
  participant M2 as Middleware 2 (auth)
  participant H as Handler

  Client->>M1: Request
  Note over M1: 開始時刻を記録
  M1->>M2: await next()
  Note over M2: 認証チェック & c.set('userId')
  M2->>H: await next()
  H-->>M2: Response 生成
  M2-->>M1: 制御が戻る
  Note over M1: 経過時間を計算してヘッダー付与
  M1-->>Client: Response
```

Middleware が `await next()` を呼ばずに `return c.json(..., 401)` と返せば、そこで処理を打ち切って後続の Middleware や Handler を実行しません。認証ガードやレート制限はこの性質を利用します。

## 型安全なContext設計（BindingsとVariables）

リクエスト単位で共有したい値（リクエスト ID や認証済みユーザー情報）は `c.set()` で格納し、後続の Handler から `c.get()` または `c.var` で取り出します。`new Hono<{ Bindings; Variables }>()` に型を渡すと、キー名と値の型が補完・検査されます。

```ts
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

type AppEnv = {
  Bindings: { API_ENV: string };
  Variables: { requestId: string };
};

const requestIdMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const id = c.req.header('x-request-id') ?? crypto.randomUUID();
  c.set('requestId', id);
  await next();
  c.header('x-request-id', id);
});

const app = new Hono<AppEnv>();
app.use('*', requestIdMiddleware);

app.get('/ping', (c) => {
  return c.json({ ok: true, requestId: c.var.requestId });
});
```

Middleware を別ファイルへ切り出すときは `createMiddleware<AppEnv>()` を使うのが定石です。インラインで書く場合と同じように `c.set()` や `c.env` の型推論が効きます。

:::message
`Bindings` には Cloudflare Workers の D1 や環境変数など「アプリ外から注入される依存」を、`Variables` には Middleware がリクエストごとに計算する一時データを入れます。両者の責務を混ぜないことが見通しを保つコツです。
:::

## 適用範囲と登録順のルール

`app.use()` は第1引数のパスパターンに一致するリクエストにだけ適用されます。しかも **登録した順に上から実行** されるため、どの Middleware を先に置くかが重要です。

```ts
import { logger } from 'hono/logger';
import { timing } from 'hono/timing';

app.use('*', logger());          // 1. 全リクエストをログ出力
app.use('*', timing());          // 2. Server-Timing ヘッダーで処理時間を計測
app.use('/api/*', authGuard);    // 3. /api 配下だけに認証を適用
```

よくある落とし穴は `app.get('/api/memos', ...)` を登録した **あと** に `app.use('/api/*', authGuard)` を書いてしまうケースです。後から書いた Middleware は先に登録したルートを通過しないことがあるため、グローバル Middleware やパス単位の Middleware はルート定義より前にまとめて配置します。

## よく使う組み込みMiddleware

Hono には依存ゼロの標準 Middleware が多数同梱されています。自前で書く前にまず標準モジュールを確認すると無駄がありません。

| モジュール | 役割 |
|---|---|
| `hono/logger` | メソッド・パス・ステータス・所要時間をコンソール出力 |
| `hono/request-id` | リクエスト ID の生成と `c.var.requestId` への格納 |
| `hono/timing` | `Server-Timing` ヘッダーで処理時間の内訳を計測 |
| `hono/etag` | レスポンスの ETag 生成と `304 Not Modified` 応答 |
| `hono/cors` / `hono/secure-headers` | CORS 許可設定とセキュリティヘッダー付与（第15章で詳説） |

次章ではリクエストの入力を安全に検証し、TypeScript の型まで自動で引き継ぐ Zod バリデーション（`@hono/zod-validator`）を学びます。
