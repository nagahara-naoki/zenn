---
title: "ContextとMiddleware"
---

API が大きくなると、すべてのルートに共通する処理が増えてきます。リクエストログ、リクエスト ID の付与、CORS、セキュリティヘッダー、認証ユーザーの特定などです。これらを各 Handler にコピペすると、漏れや不整合が必ず起きます。

リクエスト単位の情報の入れ物である `Context`（特に `Bindings` と `Variables`）の型付けと、共通処理を前後に差し込む **Middleware** の仕組みを整理します。

## Contextが持つ3つの領域

Handler や Middleware に渡される `c`（`Context`）には、大きく3つの役割があります。

| プロパティ / メソッド | 役割 | 型の定義先 |
|---|---|---|
| `c.req` / `c.res` | リクエストの読み取りとレスポンスの操作 | Hono 組み込み |
| `c.env` | 環境変数、Secrets、D1・KV などの Bindings | `Env['Bindings']` |
| `c.set()` / `c.get()` / `c.var` | Middleware から Handler へ渡すリクエスト固有の値 | `Env['Variables']` |

`new Hono<Env>()` のようにジェネリクスへ `Bindings` と `Variables` の型を渡すと、アプリ全体で `c.env` と `c.var`（`c.get()` の読み取り専用エイリアス）に完全な補完が効きます。

```ts:src/types.ts
export type AppBindings = {
  APP_ENV: string;
};

export type AppVariables = {
  requestId: string;
};

export type AppEnv = {
  Bindings: AppBindings;
  Variables: AppVariables;
};
```

`c.env` は外側の実行環境から渡されるもの、`c.var`（`Variables`）は1回のリクエスト処理の中で Middleware がセットして後続へ渡すものと区別すると迷いません。

## MiddlewareのOnion Model

Middleware は `app.use()` で登録します。関数内で `await next()` を呼ぶと次の Middleware や Handler へ進み、戻ってきたあとに後処理を実行できます。

```mermaid
sequenceDiagram
  participant C as Client
  participant M1 as Logger / RequestID
  participant M2 as Auth Middleware
  participant H as Handler

  C->>M1: Request
  Note over M1: 前処理 (requestId を c.set)
  M1->>M2: await next()
  Note over M2: 前処理 (認証チェック)
  alt 認証NG
    M2-->>M1: 401 Response (next()を呼ばない)
  else 認証OK
    M2->>H: await next()
    H-->>M2: 200 Response
    M2-->>M1: Response
  end
  Note over M1: 後処理 (所要時間ログ・ヘッダー追加)
  M1-->>C: HTTP Response
```

前処理は登録順（外側 → 内側）、後処理は逆順（内側 → 外側）に実行されます。また、認証失敗やサイズ超過などで `await next()` を呼ばずに `return c.json(..., 401)` と返せば、Handler を実行せずにリクエストを止められます。

## 組み込みMiddleware

Hono は外部依存ゼロの組み込み Middleware を多数備えています。API 開発で頻出するものは次のとおりです。

| Middleware | import 元 | 主な用途 |
|---|---|---|
| `logger()` | `hono/logger` | 開発時のリクエスト／レスポンスログ出力 |
| `requestId()` | `hono/request-id` | リクエストごとの追跡 ID を `c.var.requestId` とヘッダーに設定 |
| `cors()` | `hono/cors` | ブラウザからのクロスオリジン呼び出しを許可 |
| `secureHeaders()` | `hono/secure-headers` | `X-Content-Type-Options` などのセキュリティヘッダー付与 |
| `bodyLimit()` | `hono/body-limit` | 巨大なリクエストボディによる負荷を防止 |
| `timeout()` | `hono/timeout` | 応答が返らない処理を一定時間で打ち切る |
| `jwt()` | `hono/jwt` | Bearer トークンの署名・クレーム検証（第14章で使用） |

`src/index.ts` に基本的な Middleware を組み込む例です。

```ts:src/index.ts
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { requestId, type RequestIdVariables } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';

type AppEnv = {
  Variables: RequestIdVariables;
};

export const app = new Hono<AppEnv>();

app.use(logger());
app.use('*', requestId());
app.use('*', secureHeaders());
app.use(
  '*',
  cors({
    origin: 'http://localhost:5173',
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.get('/health', (c) => {
  return c.json({
    ok: true,
    requestId: c.var.requestId,
  });
});
```

`requestId()` が提供する `RequestIdVariables` を `AppEnv['Variables']` へ組み込むだけで、`c.var.requestId` が自動的に `string` として型推論されます。

## 独自Middlewareの作成

再利用したい独自 Middleware は `hono/factory` の `createMiddleware()`（または Hono v5 で追加された `hono/handler` の `defineMiddleware()`）で定義すると、`c` と `next` に正しい型が付きます。

```ts:src/middleware/response-time.ts
import { createMiddleware } from 'hono/factory';

export const responseTime = createMiddleware(async (c, next) => {
  const start = performance.now();

  await next();

  const elapsed = (performance.now() - start).toFixed(1);
  c.header('X-Response-Time', `${elapsed}ms`);
});
```

`c.env` の設定値を Middleware オプションへ渡したい場合（たとえば本番の CORS オリジンや JWT シークレット）は、リクエストごとに `c.env` を読めるラッパーとして書きます。Cloudflare Workers ではモジュール読み込み時に `c.env` がまだ存在しないため、リクエスト時に組み立てるこの書き方を使います。

```ts
app.use('/api/*', (c, next) => {
  const middleware = cors({
    origin: c.env.ALLOWED_ORIGIN,
  });
  return middleware(c, next);
});
```

## MiddlewareとHandlerの役割分担

Middleware は便利ですが、業務ロジックまで入れ始めるとどのルートで何が動いているかが追いにくくなります。ログ、リクエスト ID、CORS、セキュリティヘッダー、ボディサイズ制限、認証ユーザーの取得といった複数ルートに横断する処理だけを Middleware に置き、入力値の業務チェック、DB からのタスク検索、所有者チェックを含む個別の更新ルールは Handler や Service に置きます。

次章では外部から届く `unknown` な入力を API の境界で安全に検証する実行時バリデーションと Zod を学びます。
