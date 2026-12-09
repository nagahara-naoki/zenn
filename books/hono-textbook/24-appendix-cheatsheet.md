---
title: "用語集と目的別チートシート"
---

日々の開発で「あの API の書き方や import 元は何だったか」「どのステータスコードやコマンドを選べばよかったか」「この用語の意味は何か」をすぐ確認するための逆引きリファレンスです。

## 目的別APIクイックリファレンス（Hono v5）

### ルーティング・入出力・バリデーション・エラー

| やりたいこと | 書き方 / API | 参照章 |
|---|---|---|
| HTTP メソッド別にルート登録 | `app.get()` / `post()` / `put()` / `patch()` / `delete()` | 第4章 |
| 複数メソッド・複数パスをまとめて登録 | `app.on(['GET', 'HEAD'], '/health', handler)` / `app.all()` | 第4章 |
| パスパラメータ・クエリ・ヘッダーを読む | `c.req.param('id')` / `c.req.query('q')` / `c.req.queries('tag')` / `c.req.header('Authorization')` | 第5章 |
| JSON / テキスト / フォームボディを読む | `await c.req.json()`（v5 は `unknown`） / `c.req.text()` / `c.req.parseBody()` | 第5章 |
| JSON・テキスト・HTML・リダイレクトを返す | `c.json(data, 201)` / `c.text('ok')` / `c.html(<Page />)` / `c.redirect('/new', 302)` | 第5章 |
| ボディなしの 204 を返す | `return c.body(null, 204)`（※v5 は `c.json(undefined)` 不可） | 第5章・第23章 |
| レスポンスヘッダーを追加・追記する | `c.header('Cache-Control', 'no-store')` / `{ append: true }` | 第5章 |
| Context へ型付きで値を渡す・読む | `c.set('requestId', id)` / `c.var.requestId`（`c.get('requestId')`） | 第6章 |
| Zod で入力検証し型安全に取り出す | `zValidator('json' \| 'query' \| 'param', schema)` ＋ `c.req.valid(...)` | 第7章 |
| 未定義ルートと共通エラー処理 | `app.notFound(handler)` / `app.onError((err, c) => ...)` | 第8章 |
| 子ルートを型推論を保って結合する | `new Hono().basePath('/api').route('/memos', memosRoute)` | 第10章 |
| Handler を型安全に別ファイルへ分離する | `createFactory().createHandlers(...)` | 第10章 |
| スタンドアロン Handler（v5 Experimental） | `defineHandler()` / `defineMiddleware()` / `composeHandlers()` / `respondWith()` | 第10章 |
| サーバー起動なしで単体・結合テストする | `await app.request('/memos', init, env)` / `testClient(app)` | 第9章 |

### 組み込みMiddleware・Helperのimport元一覧

| 機能 | import 元 | 主なエクスポート | 参照章 |
|---|---|---|---|
| リクエストログ | `hono/logger` | `logger` | 第6章 |
| リクエスト ID | `hono/request-id` | `requestId`, `RequestIdVariables` | 第6章 |
| 処理時間計測 | `hono/timing` | `timing`, `startTime`, `endTime` | 第6章 |
| ETag / タイムアウト | `hono/etag` / `hono/timeout` | `etag` / `timeout` | 第6章 |
| CORS | `hono/cors` | `cors` | 第15章 |
| セキュリティヘッダー | `hono/secure-headers` | `secureHeaders` | 第15章 |
| ボディサイズ制限 | `hono/body-limit` | `bodyLimit` | 第15章 |
| CSRF 保護（Cookie 認証時） | `hono/csrf` | `csrf` | 第15章 |
| Cookie 操作 | `hono/cookie` | `getCookie`, `setCookie`, `deleteCookie`, `getSignedCookie`, `setSignedCookie` | 第5章・第23章 |
| 低レベルバリデーション | `hono/validator` | `validator` | 第7章 |
| HTTP 例外 | `hono/http-exception` | `HTTPException` | 第8章 |
| 型付き Factory / Middleware | `hono/factory` | `createFactory`, `createMiddleware` | 第6章・第10章 |
| スタンドアロン Handler（v5） | `hono/handler` | `defineHandler`, `defineMiddleware`, `composeHandlers` | 第10章 |
| JWT 発行・検証 | `hono/jwt` | `sign`, `verify`, `decode`, `jwt`, `JwtVariables` | 第14章 |
| RPC クライアント | `hono/client` | `hc`, `InferRequestType`, `InferResponseType` | 第16章 |
| テストクライアント | `hono/testing` | `testClient` | 第9章 |
| 環境変数・ランタイム判定 | `hono/adapter` | `env`, `getRuntimeKey` | 第18章 |
| Streaming / SSE | `hono/streaming` | `stream`, `streamText`, `streamSSE` | 第19章 |
| サーバー JSX / レイアウト / CSS | `hono/jsx` / `hono/jsx-renderer` / `hono/css` | `FC`, `Suspense`, `ErrorBoundary`, `jsxRenderer`, `css`, `Style` | 第20章 |
| クライアント JSX / Signals（v5） | `hono/jsx/dom` / `hono/jsx/signal` | `render`, `hydrate`, `signal`, `computed`, `effect`, `batch`, `untracked` | 第21章 |
| ルート情報・マウント（v5 移行先） | `hono/route` / `hono/mount` | `routePath`, `matchedRoutes` / `mount` | 第23章 |

### 外部・アダプターパッケージ一覧（Hono v5）

| パッケージ | 役割 | 参照章 |
|---|---|---|
| `@hono/zod-validator` | Zod によるリクエスト検証 Middleware（`zValidator`） | 第7章 |
| `@hono/standard-validator` | Standard Schema 対応バリデーション Middleware（`sValidator`） | 第7章 |
| `@hono/zod-openapi` | Zod スキーマから OpenAPI 3.1 仕様を自動生成（`OpenAPIHono`, `createRoute`） | 第17章 |
| `@hono/swagger-ui` / `@scalar/hono-api-reference` | OpenAPI JSON をブラウザ表示する仕様書 UI | 第17章 |
| `@hono/cloudflare-workers` | Cloudflare Workers 向け `upgradeWebSocket` / `serveStatic`（v5 で分離） | 第18章・第19章 |
| `@hono/node-server` / `@hono/node-ws` | Node.js（22.12+）向け HTTP サーバー `serve()` / WebSocket | 第18章・第19章 |
| `@hono/bun` / `@hono/deno` | Bun / Deno 向け `serveStatic`, `upgradeWebSocket`（v5 で分離） | 第18章・第19章 |
| `@hono/vercel` / `@hono/aws-lambda` / `@hono/netlify` / `@hono/service-worker` | 各サーバーレス環境向け `handle()` / `fire()`（v5 で分離） | 第18章・第23章 |
| `@hono/cli` | サーバー不要の検証 CLI（`hono routes` / `request` / `batch` / `snapshot` / `diff` / `browse`） | 第3章・第22章 |
| `@cloudflare/vitest-pool-workers` | Workers ランタイム + ローカル D1 上での Vitest 結合テスト | 第12章 |

## HTTPステータスコード逆引き表

| コード | 意味 | API での典型的な使いどころ |
|---|---|---|
| `200 OK` | 成功（ボディあり） | `GET` の取得結果、`PATCH` / `PUT` の更新結果 |
| `201 Created` | 新規作成に成功 | `POST` によるリソース作成 |
| `204 No Content` | 成功（ボディなし） | `DELETE` の完了、ボディ不要な状態更新（`c.body(null, 204)`） |
| `304 Not Modified` | 変更なし | `etag()` によるキャッシュヒット応答 |
| `400 Bad Request` | 入力不正 | Zod バリデーション失敗、構文エラーの JSON |
| `401 Unauthorized` | 未認証 | JWT 欠落、期限切れ、署名不正 |
| `403 Forbidden` | 権限不足 | ロール不足、他人のリソースに対する操作（IDOR 拒否） |
| `404 Not Found` | 対象なし | 未定義ルート、指定 ID のレコード未存在 |
| `409 Conflict` | 状態の競合 | `UNIQUE` 制約違反、タイトルやメールアドレスの重複登録 |
| `413 Payload Too Large` | サイズ超過 | `bodyLimit()` の上限超過 |
| `500 Internal Server Error` | サーバー内部障害 | 予期しない例外（内部詳細はログへ、クライアントへは汎用文言） |
| `504 Gateway Timeout` | タイムアウト | `timeout()` Middleware の制限超過 |

## よく使うコマンド一覧

```bash
# プロジェクト作成（Hono v5 + @hono/cli + AGENTS.md）
pnpm create hono@latest my-app

# Hono CLI（サーバーを起動せずに検証）
pnpm exec hono routes
pnpm exec hono request /health
pnpm exec hono request /memos -X POST -H "Content-Type: application/json" -d '{"title":"確認"}'
pnpm exec hono batch --requests '[{"path":"/health"},{"path":"/memos"}]'
pnpm exec hono snapshot save
pnpm exec hono diff

# Cloudflare Workers & D1（Wrangler）
pnpm exec wrangler d1 create memo-db
pnpm exec wrangler d1 migrations create memo-db <migration_name>
pnpm exec wrangler d1 migrations apply memo-db --local
pnpm exec wrangler d1 migrations apply memo-db --remote
pnpm exec wrangler types --env-interface CloudflareBindings
pnpm exec wrangler secret put JWT_SECRET
pnpm dev

# 型チェックとテスト
pnpm exec tsc --noEmit
pnpm exec vitest run
pnpm exec vitest run --config vitest.workers.config.ts

# コーディングエージェント向け公式 Skills の導入
npx skills add honojs/skills
```

## 用語集

| 用語 | 意味 |
|---|---|
| AppType | メソッドチェーンで構築した Hono アプリの型（`typeof app`）。`hc<AppType>()` へ渡して型安全な RPC クライアントを作る |
| Bindings（`c.env`） | Cloudflare Workers などの実行環境からアプリへ注入される D1・KV・R2・環境変数・Secrets の総称 |
| Context（`c`） | 1回のリクエスト処理の中で `c.req`・`c.res`・`c.env`・`c.var` を束ねる Hono の中心オブジェクト |
| Cursor Pagination | 末尾レコードの基準値（カーソル）を使って次ページを引く方式。大規模データや新着の多い一覧に向く |
| Fake / Mock | Fake はインメモリ配列などで振る舞いを簡易実装するテストダブル、Mock は呼び出し履歴を検証するテストダブル |
| Handler | ルートに一致したリクエストを処理し、`Response` を返す関数 |
| Hono CLI（`@hono/cli`） | Hono アプリを直接読み込み、開発サーバーなしでリクエスト検証やスナップショット差分検出を行う CLI ツール |
| Hono RPC | サーバー側のルート型とクライアント側の `hc()` を TypeScript の型だけで結びつける仕組み |
| IDOR / BOLA | URL の ID を他人の値に差し替えることで権限外データへアクセスできてしまうオブジェクトレベルの認可漏れ脆弱性 |
| Middleware | `await next()` を挟んで Handler の前後に共通処理（ログ・CORS・認証・検証など）を差し込む仕組み |
| Offset Pagination | `page` と `limit`（SQL の `OFFSET`）でページを切り出す方式。管理画面やページ番号移動に向く |
| Onion Model | 複数の Middleware が外側から内側へ前処理を実行し、Handler の後に内側から外側へ後処理を実行する構造 |
| Prepared Statement | `?` プレースホルダと `.bind()` で SQL 構文と値を分離し、SQL インジェクションを防ぐ仕組み |
| Repository | データベース（D1）やインメモリ `Map` などの永続化詳細を抽象化し、Service から分離する層 |
| Service | HTTP や DB の詳細から独立し、業務ルール・所有者認可・`AppError` の判断を担当する層 |
| Signals（`hono/jsx/signal`） | `signal`・`computed`・`effect` により値の変化を自動追跡し、必要な DOM だけを更新する v5 のリアクティブ機能 |
| Standard Schema | Zod・Valibot・ArkType などの TypeScript バリデーションライブラリが実装する共通仕様 |
| Variables（`c.var`） | Middleware で `c.set()` し、後続の Handler で `c.get()` / `c.var` から型安全に参照するリクエスト内共有値 |
| 認証（Authentication） | リクエスト送信者が誰であるかを検証すること（失敗時は `401 Unauthorized`） |
| 認可（Authorization） | 認証済みユーザーが対象リソースへ操作権限を持つか検証すること（失敗時は `403 Forbidden`） |

Hono は小さいフレームワークだからこそ、Web 標準 API、TypeScript の型境界、層分離、テスト、そしてエージェント連携までが明快に見通せます。各章の最小コードと第22章の統合例を出発点として、ご自身のプロジェクトに必要な機能（KV・R2・Queues・Durable Objects・HonoX など）を少しずつ組み合わせてみてください。
