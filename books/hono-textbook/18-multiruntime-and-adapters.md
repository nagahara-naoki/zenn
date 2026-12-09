---
title: "マルチランタイム対応とv5アダプター構成"
---

JavaScript / TypeScript のサーバー実行環境（ランタイム）は、かつての Node.js 一択から Cloudflare Workers・Bun・Deno・AWS Lambda・Vercel Edge へと広がりました。Hono の最大の強みは、アプリ本体を Web 標準 API だけで書くことで **ランタイムを乗り換えてもビジネスロジックを書き直さずに済む** 点にあります。

ここではマルチランタイム設計の境界線、各ランタイムのエントリーポイント、**Hono v5 で再編された `@hono/*` アダプターパッケージ群**、`hono/adapter` の環境変数ヘルパー、そしてマルチランタイムで陥りやすい失敗を詳しく整理します。

## Honoが共通化する範囲とアダプターの役割

どのランタイムでも共通して動く部分（ルーティング・Middleware・Zod 検証・エラー処理・ビジネスロジック）は純粋な `src/app.ts` へ閉じ込め、ランタイム固有の起動方法や静的ファイル配信・WebSocket 接続だけを薄い「エントリーポイント＋アダプター」に隔離します。

```mermaid
flowchart LR
  App["src/app.ts<br/>Web標準 API のみ<br/>export const app = ..."] --> CF["Cloudflare Workers<br/>export default app"]
  App --> Node["Node.js (22.12+)<br/>@hono/node-server"]
  App --> Bun["Bun<br/>export default app"]
  App --> Deno["Deno<br/>Deno.serve(app.fetch)"]
  App --> AWS["AWS Lambda / Vercel<br/>handle(app)"]
```

## 各ランタイムのエントリーポイント実装

`src/app.ts` が `export const app = new Hono()...` を公開していれば、各環境の起動ファイルはわずか数行で済みます。

```ts
// 1. Cloudflare Workers / Bun
import { app } from './app';
export default app;

// 2. Node.js 22.12+（pnpm add @hono/node-server）
import { serve } from '@hono/node-server';
import { app } from './app';
serve({ fetch: app.fetch, port: 3000 }, (info) => {
  console.log(`Listening on http://localhost:${info.port}`);
});

// 3. Deno
import { app } from './app';
Deno.serve({ port: 3000 }, app.fetch);

// 4. AWS Lambda（pnpm add @hono/aws-lambda）
import { handle } from '@hono/aws-lambda';
import { app } from './app';
export const handler = handle(app);

// 5. Vercel（pnpm add @hono/vercel）
import { handle } from '@hono/vercel';
import { app } from './app';
export const GET = handle(app);
export const POST = handle(app);
```

## Hono v5の大きな変更：@hono/* アダプター分離

Hono v4 では `hono/cloudflare-workers` や `hono/bun` のように全ランタイムのアダプターが `hono` 本体へ同梱されていました。しかし Workers しか使わないプロジェクトでも Lambda や Deno のコードまでインストールされる無駄がありました。

そこで **Hono v5 ではすべてのランタイムアダプターが独立した `@hono/*` パッケージへ分離** され、コアパッケージのサイズが約46%削減されました。

| Hono v4 の import | Hono v5 の独立パッケージ | 主なエクスポート |
|---|---|---|
| `hono/cloudflare-workers` | `@hono/cloudflare-workers` | `serveStatic`, `upgradeWebSocket` |
| `hono/bun` | `@hono/bun` | `serveStatic`, `upgradeWebSocket` |
| `hono/deno` | `@hono/deno` | `serveStatic`, `upgradeWebSocket` |
| `hono/vercel` | `@hono/vercel` | `handle` |
| `hono/aws-lambda` | `@hono/aws-lambda` | `handle`, `streamHandle` |
| `hono/lambda-edge` | `@hono/lambda-edge` | `handle` |
| `hono/netlify` | `@hono/netlify` | `handle` |
| `hono/service-worker` | `@hono/service-worker` | `handle`, `fire` |
| `hono/cloudflare-pages` | 廃止（代替なし） | Cloudflare Workers + Static Assets を使用 |

なお Node.js 向けの HTTP サーバーは従来どおり `@hono/node-server`、Node.js 向け WebSocket は `@hono/node-ws` を使用します。静的ファイルを配信したい場合も、Cloudflare Workers では `wrangler.jsonc` の `assets` 設定（Workers Static Assets）を使うのが現在の標準です。

## 環境変数の共通読み取りAPI（hono/adapter）

ランタイムごとに環境変数の置き場所は異なります（Cloudflare Workers は `c.env`、Node.js / Bun は `process.env`、Deno は `Deno.env`）。コア本体に残っている `hono/adapter` の `env(c)` と `getRuntimeKey()` を使えば、ランタイムを切り替えながら同じコードで環境変数を安全に読み取れます。

```ts
import { Hono } from 'hono';
import { env, getRuntimeKey } from 'hono/adapter';

const app = new Hono();

app.get('/info', (c) => {
  const { API_ENV } = env<{ API_ENV?: string }>(c);
  const runtime = getRuntimeKey(); // 'workerd' | 'node' | 'bun' | 'deno' | 'fastly' など

  return c.json({
    runtime,
    apiEnv: API_ENV ?? 'development',
  });
});
```

`env(c)` は第2引数にランタイムキーを明示指定することもできますが、通常は自動判定に任せて問題ありません。

## マルチランタイム設計でよくある3つの失敗

せっかく Hono を使っていても、次の3つをアプリ本体へ混ぜてしまうと別のランタイムへ移行できなくなります。

1. `process.env` をアプリ内で直接参照する：Cloudflare Workers ではデフォルトで `process.env` が空（または未定義）になります。必ず `env(c)` または `c.env` 経由で受け取ります。
2. Node.js 固有モジュール（`node:fs`・`node:crypto` 等）を業務ロジックへ持ち込む：ハッシュ計算や UUID 生成は Web 標準の `crypto.randomUUID()` や `crypto.subtle`（Web Crypto API）を使えば全ランタイムで同じコードが動きます。
3. モジュールスコープ変数へキャッシュやセッションを溜める：Node.js の常駐プロセスでは動いているように見えても、Workers や AWS Lambda のサーバーレス環境ではリクエストごとにインスタンスが切り替わり状態が消えます。永続状態は必ず D1・KV・外部 DB へ逃がします。

### ランタイム固有機能を使ってよい場所

D1 バインディングや Node.js のファイルシステムなど、どうしても特定環境が必要な処理は Repository 実装クラスとエントリーポイントだけに閉じ込めます。第11章のように `MemoRepository` インターフェースを挟んでおけば、将来 Cloudflare D1 から PostgreSQL（Node.js / Hyperdrive）へ切り替える場合でも、`MemoService` と Handler は1行も変えずに差し替えられます。

次章では通常の JSON 応答を越えて、生成 AI の逐次出力やリアルタイム通知・チャットを実現する Streaming・SSE・WebSocket の API と実装を学びます。
