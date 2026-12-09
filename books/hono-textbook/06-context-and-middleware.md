---
title: "ContextとMiddlewareの仕組み"
---

API を育てていくと、アクセスログ、リクエスト ID の付与、CORS 設定、JWT 認証といった「複数のルートにまたがる共通処理」が必ず出てきます。これらをすべての Handler にコピペすると変更漏れやセキュリティ事故のもとになります。

Hono では共通処理を **Middleware** として切り出し、リクエスト単位の共有オブジェクトである Context（`c`）を通じて Handler と安全にデータを受け渡します。ここでは Context の内部構造（`Bindings` と `Variables`）、Middleware の実行モデル、`await next()` の挙動、そして標準 Middleware の使い分けを詳しく学びます。

## Context（c）の全体像と寿命

Handler や Middleware の第1引数として渡される `c`（`Context`）には、1回のリクエストを処理するために必要な情報がすべて集約されています。

| プロパティ / メソッド | 役割 | 主な使いどころ |
|---|---|---|
| `c.req` | リクエスト情報（`HonoRequest`） | パス・クエリ・ヘッダー・ボディの読み取り |
| `c.res` | 生成された `Response` オブジェクト | Middleware の後処理でステータス確認やヘッダー加工 |
| `c.env` | 外部環境から注入される `Bindings` | D1・KV・R2・環境変数・シークレット鍵の参照 |
| `c.set()` / `c.get()` / `c.var` | リクエスト内共有値（`Variables`） | Middleware が解決した `requestId` やログインユーザー情報の受け渡し |
| `c.executionCtx` | Workers の `ExecutionContext` | `waitUntil()` でレスポンス返却後に非同期ログ送信などを行う |

### Contextの寿命とグローバル変数との決定的な違い

Context は 1つの HTTP リクエストが届いた瞬間に生成され、レスポンスを返し終えると破棄されます。

```ts
// NG: モジュールスコープ変数へリクエスト情報を保存すると、並行リクエスト同士で値が混ざる
let currentUserId = '';
app.use('*', async (c, next) => {
  currentUserId = c.req.header('x-user-id') ?? '';
  await next();
});

// OK: リクエスト固有の値は必ず Context の c.set() へ格納する
app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-user-id') ?? '');
  await next();
});
```

Cloudflare Workers や Node.js は1つのプロセス内で複数のリクエストを並行処理します。ユーザー情報やリクエスト ID をモジュール変数へ置くと、別ユーザーのデータが漏れる深刻なバグになりかねません。リクエストに紐づく状態は必ず `c.set()` に閉じ込めます。

## BindingsとVariablesの型設計

`new Hono<{ Bindings: ...; Variables: ... }>()` のようにジェネリクスで型を渡すと、`c.env`・`c.set()`・`c.get()`・`c.var` のすべてで厳格な型チェックと補完が効きます。

- Bindings（`c.env`）：アプリの外側（Wrangler や実行環境）から渡される不変の依存（`DB: D1Database`、`JWT_SECRET: string` など）。
- Variables（`c.var`）：Middleware がリクエスト処理の途中で計算して `c.set()` する値（`requestId: string`、`user: JwtUser` など）。

```ts
import { Hono } from 'hono';

type AppEnv = {
  Bindings: {
    API_ENV: string;
    JWT_SECRET: string;
  };
  Variables: {
    requestId: string;
  };
};

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  const id = c.req.header('x-request-id') ?? crypto.randomUUID();
  c.set('requestId', id);
  await next();
  c.header('x-request-id', id);
});

app.get('/ping', (c) => {
  // c.get('requestId') と c.var.requestId は同じ型安全アクセス
  return c.json({ env: c.env.API_ENV, requestId: c.var.requestId });
});
```

`c.get('requestId')` と `c.var.requestId` はどちらも同じ値を返します。読み取り専用オブジェクトとして参照できる `c.var` の方が記述が短く見通しがよいため、本書では読み取りに `c.var` を使います。

## Middlewareの仕組みとオニオンモデル

Handler が `(c) => Response` なのに対し、Middleware は `(c, next) => Promise<Response | void>` の形を取ります。`await next()` を呼ぶ前の処理がリクエストの前処理、`await next()` から戻ってきた後の処理がレスポンスの後処理になります。

複数の Middleware を登録すると、玉ねぎの皮のように外側から内側へ入り、Handler の実行後に内側から外側へ戻っていきます（オニオンモデル）。

```mermaid
sequenceDiagram
  participant Client
  participant M1 as Middleware 1 (logger / timing)
  participant M2 as Middleware 2 (requestId / auth)
  participant H as Handler

  Client->>M1: Request
  Note over M1: 前処理: 開始時刻を記録
  M1->>M2: await next()
  Note over M2: 前処理: requestId 生成・認証チェック
  M2->>H: await next()
  H-->>M2: Response 生成 (c.res へ格納)
  Note over M2: 後処理: X-Request-Id ヘッダーを付与
  M2-->>M1: 制御が戻る
  Note over M1: 後処理: 処理時間を計算してログ出力
  M1-->>Client: Response
```

### await next() の3つのエッジケース

Middleware を書くときに必ず押さえておきたいのが、`next()` 周りの挙動です。

1. `await next()` を呼ばずに `return c.json(..., 401)` した場合：そこで処理がショートサーキット（中断）され、後続の Middleware や Handler は一切実行されません。認証ガードやメンテナンスモード、レート制限はこの仕組みを使います。
2. `await next()` を呼ばず、何も `return` しなかった場合：レスポンスが生成されず意図しない 404 やエラーの原因になります。通過させるときは必ず `await next()` を書きます。
3. `await next()` の中で例外が起きた場合：Hono は内側の例外を捕捉して `app.onError()` のレスポンスを `c.res` へセットしたうえで、外側の Middleware の後処理へ制御を戻します。そのためログ Middleware はエラー発生時でも `c.res.status`（例：`500`）を正しく記録できます。

```ts
// 例: 認証ガード（条件を満たさなければ next() を呼ばず即座に返す）
app.use('/admin/*', async (c, next) => {
  if (c.req.header('x-admin-key') !== c.env.ADMIN_KEY) {
    return c.json({ error: { code: 'UNAUTHORIZED', message: '認証が必要です' } }, 401);
  }
  await next();
});
```

## app.use()のパス指定と登録順の罠

`app.use(path, middleware)` は指定パスに一致するリクエストにだけ適用されます（パスを省略すると `'*'` と同じ意味になります）。

ここで最も多いバグが登録順のミスです。Hono はルートも Middleware も登録順に評価するため、ルート定義より後ろに書いた Middleware はそのルートに適用されません。

```ts
// NG: /api/memos を登録した後に authMiddleware を書いている
app.get('/api/memos', (c) => c.json({ items: [] }));
app.use('/api/*', authMiddleware);

// OK: Middleware は必ず対象ルートより前に登録する
app.use('*', logger());
app.use('/api/*', authMiddleware);
app.get('/api/memos', (c) => c.json({ items: [] }));
```

グローバル Middleware → パス限定 Middleware → ルート定義、の順に上から並べるのを固定ルールにすると迷いません。

## createMiddleware()で別ファイルへ切り出す

Middleware を再利用するために別ファイルへ切り出すときは、`hono/factory` の `createMiddleware<AppEnv>()` を使います。普通の関数として `(c, next) => ...` と書くと `c` の型注釈を手書きする羽目になりますが、`createMiddleware` で包めば `c.env` や `c.set()` の型推論が自動で効きます。

```ts
// src/middleware/request-id.ts
import { createMiddleware } from 'hono/factory';

export type RequestIdEnv = {
  Variables: { requestId: string };
};

export const customRequestId = createMiddleware<RequestIdEnv>(async (c, next) => {
  const id = c.req.header('x-request-id') ?? crypto.randomUUID();
  c.set('requestId', id);
  await next();
  c.header('x-request-id', id);
});
```

第14章の `requireAuth` や第15章の `requireRole` も同じ `createMiddleware` パターンで作ります。

## 主要な組み込みMiddleware詳解

Hono には外部依存ゼロの実用的な Middleware が多数同梱されています。自前で書く前にまず標準モジュールを確認します。

| モジュール | 関数 | 役割とポイント |
|---|---|---|
| `hono/logger` | `logger()` | メソッド・パス・ステータス・所要時間を出力。開発時のデバッグに便利 |
| `hono/request-id` | `requestId()` | リクエスト ID を自動生成して `c.var.requestId` と `X-Request-Id` へ設定 |
| `hono/timing` | `timing()` | `Server-Timing` ヘッダーで処理時間の内訳をブラウザ DevTools へ送信 |
| `hono/etag` | `etag()` | レスポンスボディから ETag を生成し、一致時は `304 Not Modified` を返す |
| `hono/timeout` | `timeout(ms)` | 指定時間を超えた処理を打ち切って `504 Gateway Timeout` を返す |
| `hono/cors` | `cors()` | クロスオリジン許可ヘッダーとプリフライト応答を自動化（第15章） |
| `hono/secure-headers` | `secureHeaders()` | セキュリティ関連レスポンスヘッダーを一括付与（第15章） |
| `hono/body-limit` | `bodyLimit()` | 巨大なリクエストボディを拒否して DoS を防止（第15章） |
| `hono/csrf` | `csrf()` | Cookie 認証時のクロスサイトリクエストフォージェリを防止（第15章） |

たとえば `hono/timeout` と `hono/timing` は次のように数行で組み合わせられます。

```ts
import { logger } from 'hono/logger';
import { requestId } from 'hono/request-id';
import { timeout } from 'hono/timeout';

app.use('*', logger());
app.use('*', requestId());
app.use('/api/*', timeout(5000)); // 5秒を超えたら 504 を返す
```

## Middlewareを使いすぎない判断基準

Middleware は強力ですが、何でも Middleware に詰め込むと処理の流れが追いにくくなります。迷ったときは次の基準で切り分けます。

- Middleware に置くもの：ログ、リクエスト ID、CORS、セキュリティヘッダー、認証・ロール確認、入力バリデーションのように「複数ルートで共通して動き、個別の業務ロジックを知らなくてよい処理」。
- Handler や Service に置くもの：特定リソースの所有権判定、DB からのデータ取得と加工、業務ルールの検証（重複チェックや上限判定など）。

「その処理がないとルート単体の動作が読めなくなる業務ルール」は Middleware に隠さず、第11章の Service 層へ明示的に書きます。

次章では外部から届く `unknown` な入力を安全に検証し、TypeScript の型まで自動で確定させる入力バリデーションと Zod 設計を詳しく学びます。
