---
title: "最初のHonoアプリを動かす"
---

Hono v5 のプロジェクトを作成し、ローカルで最初の API を動かします。Hono v5 では開発サーバーを立ち上げなくても **Hono CLI（`@hono/cli`）** でアプリを直接呼び出せます。

## 前提環境とtsconfig.json

Hono v5 は ESM 専用になったため、**Node.js 22.12 以降** が必要です。`tsconfig.json` では `moduleResolution` に `"bundler"`（または `"nodenext"` / `"node16"`）を指定します。古い `"node"`（Node10 解決）では `hono/cookie` や `hono/jwt` などのサブパスインポートを解決できません。

```json:tsconfig.json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "skipLibCheck": true,
    "types": ["./worker-configuration.d.ts"]
  }
}
```

## プロジェクトを作成する

`create-hono` で新しいプロジェクトを作成し、テンプレートに `cloudflare-workers` を選びます。

```sh
pnpm create hono@latest my-hono-app
cd my-hono-app
pnpm install
```

Hono v5 世代の `create-hono`（v0.20 以降）では `AGENTS.md` と `@hono/cli` が標準で含まれます。最新の `cloudflare-workers` テンプレートには Vite + `cloudflare.config.ts`（ポート `5173`）の構成と、従来の Wrangler + `wrangler.jsonc`（ポート `8787`）の構成があります。

:::message
本書では第12章の D1 マイグレーションや Workers テストまでを一貫して扱いやすくするため、Wrangler と `wrangler.jsonc` の構成で説明します。Vite + `cloudflare.config.ts` 構成でも、Hono アプリ本体（`src/index.ts`）と Hono CLI の使い方は同じです。
:::

Wrangler 構成の最小ファイル構成は次のとおりです。

```text
my-hono-app/
├─ src/index.ts       # Honoアプリのエントリーポイント
├─ AGENTS.md          # コーディングエージェント向けの検証手順
├─ package.json       # "type": "module" と scripts
├─ tsconfig.json      # moduleResolution: "bundler"
└─ wrangler.jsonc     # Cloudflare Workers の設定
```

`wrangler.jsonc` と `package.json` の要点だけ確認しておきます。

```jsonc:wrangler.jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-hono-app",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01"
}
```

```json:package.json
{
  "type": "module",
  "scripts": {
    "dev": "wrangler dev",
    "cf-typegen": "wrangler types --env-interface CloudflareBindings"
  },
  "dependencies": { "hono": "^5.0.0" },
  "devDependencies": { "@hono/cli": "^1.0.0", "wrangler": "^4.0.0" }
}
```

## 最小のアプリを書く

`src/index.ts` に2つのルートを用意します。テストからも読み込めるよう名前付きエクスポート（`export const app`）と、Workers 向けの `export default app` の両方を出しておきます。

```ts:src/index.ts
import { Hono } from 'hono';

export const app = new Hono();

app.get('/health', (c) => c.json({ ok: true }));
app.get('/hello/:name', (c) => {
  return c.json({ message: `Hello, ${c.req.param('name')}!` });
});

export default app;
```

## Hono CLIでサーバーを起動せずに確認する

`@hono/cli` 1.0 を使えば、開発サーバーを起動せずにルート一覧の確認とリクエスト送信ができます。

```sh
pnpm hono routes
pnpm hono request /hello/Hono
```

```json
{
  "ok": true,
  "data": {
    "status": 200,
    "headers": { "content-type": "application/json; charset=UTF-8" },
    "body": { "message": "Hello, Hono!" }
  }
}
```

生のレスポンス本文だけを見たいときは `--plain` を付けます。開発サーバーと `curl` での確認も引き続き使えます（`pnpm dev` → `curl http://localhost:8787/health`）。

## リクエストとレスポンスの往復

Hono CLI でも `wrangler dev` でも、内部で動いているのは Web 標準の `Request` を受け取って `Response` を返す `app.fetch` です。

```mermaid
sequenceDiagram
  participant Caller as 呼び出し元<br/>(Hono CLI / curl / Workers)
  participant App as Hono App (app.fetch)
  participant Handler as Handler (c) => ...

  Caller->>App: Web標準 Request (GET /hello/Hono)
  App->>Handler: ルート一致 → Context c を渡す
  Handler-->>App: c.json(...) で Response を生成
  App-->>Caller: Web標準 Response (200 OK + JSON)
```

| HTTP の要素 | Web 標準 API | Hono での主な扱い |
|---|---|---|
| メソッド・URL・ヘッダー・ボディ | `Request` / `URL` / `Headers` | `c.req`（`HonoRequest`）と `c.req.raw` |
| ステータス・ヘッダー・ボディ | `Response` / `Headers` | `c.json()` / `c.text()` / `c.body()` / `c.html()` |
| クエリ文字列の解析 | `URLSearchParams` | `c.req.query()` / `c.req.queries()` |

次章では HTTP メソッドの使い分けと、Hono の Routing・パラメータ・ワイルドカードの規則を整理します。
