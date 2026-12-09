---
title: "用語集と目的別チートシート"
---

この章は日々の開発で「あの API の import 元は何だったか」「どのコマンドを打てばよかったか」「この用語の意味は何か」をすぐ確認するための逆引きリファレンスです。

## 目的別クイックリファレンス（Hono v5）

### コア・入出力・エラー

| やりたいこと | 書き方 / import 元 | 参照章 |
|---|---|---|
| JSON レスポンスを返す | `return c.json({ task }, 201)` | 第5章 |
| ボディなしの 204 を返す | `return c.body(null, 204)`（※v5 では `c.json(undefined)` 不可） | 第5章・第9章 |
| パス／クエリ／ヘッダーを読む | `c.req.param('id')` / `c.req.query('q')` / `c.req.header('Authorization')` | 第5章 |
| JSON ボディを読む（要検証） | `zValidator('json', schema)` ＋ `c.req.valid('json')` | 第7章 |
| 未定義ルートと共通エラー処理 | `app.notFound(handler)` / `app.onError((err, c) => ...)` | 第8章 |
| 子ルートを型を保って結合する | `new Hono().route('/tasks', tasksRoute)` | 第10章 |
| スタンドアロン Handler（v5 Experimental） | `import { defineHandler, defineMiddleware, composeHandlers } from 'hono/handler'` | 第10章 |

### 組み込みMiddleware・Helperのimport元

| 機能 | import 元 | 主なエクスポート | 参照章 |
|---|---|---|---|
| リクエストログ | `hono/logger` | `logger` | 第6章 |
| リクエスト ID | `hono/request-id` | `requestId`, `RequestIdVariables` | 第6章 |
| CORS | `hono/cors` | `cors` | 第6章・第15章 |
| セキュリティヘッダー | `hono/secure-headers` | `secureHeaders` | 第6章・第15章 |
| ボディサイズ制限 | `hono/body-limit` | `bodyLimit` | 第15章 |
| CSRF 保護（Cookie 認証時） | `hono/csrf` | `csrf` | 第15章 |
| Cookie 操作 | `hono/cookie` | `getCookie`, `setCookie`, `getSignedCookie`, `setSignedCookie` | 第5章・第23章 |
| JWT 発行・検証 | `hono/jwt` | `sign`, `verify`, `jwt`, `JwtVariables` | 第14章 |
| HTTP 例外 | `hono/http-exception` | `HTTPException` | 第8章 |
| 型付き Factory | `hono/factory` | `createFactory`, `createMiddleware` | 第6章・第10章 |
| 環境変数ヘルパー | `hono/adapter` | `env`, `getRuntimeKey` | 第18章 |
| Streaming / SSE | `hono/streaming` | `stream`, `streamText`, `streamSSE` | 第19章 |
| サーバー JSX / レイアウト | `hono/jsx` / `hono/jsx-renderer` | `FC`, `ErrorBoundary`, `jsxRenderer` | 第20章 |
| クライアント JSX / Signals | `hono/jsx/dom` / `hono/jsx/signal` | `render`, `signal`, `computed`, `effect`, `batch`, `untracked` | 第21章 |
| RPC クライアント | `hono/client` | `hc`, `InferRequestType`, `InferResponseType` | 第16章 |
| テストクライアント | `hono/testing` | `testClient` | 第16章 |

### 外部・アダプターパッケージ（Hono v5）

| パッケージ | 役割 | 参照章 |
|---|---|---|
| `@hono/zod-validator` | Zod によるリクエスト検証 Middleware（`zValidator`） | 第7章 |
| `@hono/standard-validator` | Standard Schema 対応の検証 Middleware（`sValidator`） | 第7章 |
| `@hono/zod-openapi` | Zod スキーマから OpenAPI 仕様を生成（`OpenAPIHono`, `createRoute`） | 第17章 |
| `@scalar/hono-api-reference` | OpenAPI JSON を画面表示するドキュメント UI（`Scalar`） | 第17章 |
| `@hono/cloudflare-workers` | Workers 向け `upgradeWebSocket` 等（v5 で分離） | 第18章・第19章 |
| `@hono/node-server` | Node.js（22.12+）向け HTTP サーバー `serve()` | 第18章 |
| `@hono/bun` / `@hono/deno` | Bun / Deno 向け `serveStatic`, `upgradeWebSocket`（v5 で分離） | 第18章 |
| `@hono/cli` | サーバー不要の検証 CLI（`hono routes` / `request` / `batch` / `diff`） | 第3章・第22章 |
| `@cloudflare/vitest-pool-workers` | Workers ランタイム + ローカル D1 上での Vitest 実行 | 第12章 |

## よく使うコマンド一覧

```sh
# プロジェクト作成（Hono v5 + @hono/cli + AGENTS.md）
pnpm create hono@latest my-app

# Hono CLI（サーバーを起動せずに確認）
pnpm hono routes
pnpm hono request /tasks
pnpm hono request /tasks -X POST -d '{"title":"確認"}'
pnpm hono diff

# Cloudflare Workers & D1（Wrangler）
pnpm wrangler d1 migrations create hono-task-api-db <name>
pnpm wrangler d1 migrations apply hono-task-api-db --local
pnpm wrangler types --env-interface CloudflareBindings
pnpm wrangler secret put JWT_SECRET
pnpm dev

# 型チェックとテスト
pnpm exec tsc --noEmit
pnpm test
pnpm vitest run --config vitest.workers.config.ts

# コーディングエージェント向け公式 Skills の導入
npx skills add honojs/skills
```

## 用語集

| 用語 | 意味 |
|---|---|
| AppType | メソッドチェーンで構築した Hono アプリの型（`typeof app`）。`hc<AppType>()` へ渡して型安全な RPC クライアントを作る |
| Bindings（`c.env`） | Cloudflare Workers などの実行環境からアプリへ注入される D1、KV、R2、環境変数、Secrets の総称 |
| Context（`c`） | 1回のリクエスト処理の中で `c.req`・`c.res`・`c.env`・`c.var` を束ねる Hono の中心オブジェクト |
| Handler | ルートに一致したリクエストを処理し、`Response` を返す関数 |
| Hono CLI（`@hono/cli`） | Hono アプリを直接読み込み、開発サーバーなしでリクエスト検証や差分検出を JSON 出力する CLI ツール |
| Hono RPC | サーバー側のルート型とクライアント側の `hc()` を TypeScript の型だけで結びつける仕組み |
| Middleware | `await next()` を挟んで Handler の前後に共通処理（ログ・CORS・認証・検証など）を差し込む仕組み |
| Onion Model | 複数の Middleware が外側から内側へ前処理を実行し、Handler の後に内側から外側へ後処理を実行する構造 |
| Repository | データベース（D1）やインメモリ `Map` などの永続化詳細を抽象化し、Service から分離する層 |
| Service | HTTP や DB の詳細から独立し、業務ルールや所有者認可・`AppError` の判断を担当する層 |
| Signals（`hono/jsx/signal`） | `signal`・`computed`・`effect` により値の変化を自動追跡し、必要な DOM だけを更新する v5 のリアクティブ機能 |
| Standard Schema | Zod・Valibot・ArkType などの TypeScript バリデーションライブラリが実装する共通仕様 |
| Variables（`c.var`） | Middleware で `c.set()` し、後続の Handler で `c.get()` / `c.var` から型安全に参照するリクエスト内共有値 |
| 認証（Authentication） | リクエスト送信者が誰であるかを検証すること（失敗時は `401 Unauthorized`） |
| 認可（Authorization） | 認証済みユーザーが対象リソースへ操作権限を持つか検証すること（失敗時は `403 Forbidden`） |

Hono は小さいフレームワークだからこそ、Web 標準、TypeScript の型境界、層分離、テスト、そしてエージェント時代の開発ワークフローまでが透き通って見えます。本書のタスク管理 API を出発点として、ご自身のプロジェクトに合わせて不要な層は削り、必要な機能（KV・R2・Durable Objects・HonoX など）を足しながら育ててみてください。
