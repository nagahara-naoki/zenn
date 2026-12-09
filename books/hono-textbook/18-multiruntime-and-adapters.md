---
title: "マルチランタイムと@hono/*アダプター設計"
---

ここまで Cloudflare Workers と D1 を主な実行環境としてタスク管理 API を育ててきました。Hono の大きな強みは同じアプリケーション本体を Node.js、Bun、Deno、Vercel、AWS Lambda などへそのまま持ち出せる点にあります。

ただし何の設計もせずどこでも動くわけではありません。Hono v5 で再編された **`@hono/*` アダプターパッケージ** の全体像と、ランタイム固有の差異をアプリの端へ閉じ込める設計を学びます。

## 共通化できるコアとランタイム差が出る境界

Hono が吸収してくれるのは、HTTP リクエストのルーティングとレスポンス生成です。一方、サーバーの起動処理、環境変数の読み方、データベース接続、ファイルシステム、WebSocket のアップグレード処理はランタイムごとに異なります。

```mermaid
flowchart TB
  Core["共通コア (src/app.ts)<br/>createApp(deps) → Hono App (app.fetch)"]
  Core --> CF["Cloudflare Workers<br/>src/entry-workers.ts<br/>export default app"]
  Core --> Node["Node.js 22.12+<br/>src/entry-node.ts<br/>@hono/node-server serve()"]
  Core --> Bun["Bun<br/>src/entry-bun.ts<br/>export default app / Bun.serve()"]
  Core --> Deno["Deno<br/>src/entry-deno.ts<br/>Deno.serve(app.fetch)"]
```

第11章で導入した `createApp()` と Repository インターフェースは、テストのためだけでなくマルチランタイム移植の境界としてもそのまま機能します。

## Hono v5の@hono/*アダプター分離

Hono v4 では `hono/bun` や `hono/cloudflare-workers` のように本体に同梱されていたランタイム別アダプターが、**Hono v5 ではすべて独立した `@hono/*` パッケージへ分離**されました。

| 実行環境 | v5 のパッケージ名 | 主な用途 |
|---|---|---|
| Cloudflare Workers | `@hono/cloudflare-workers` | `upgradeWebSocket()` 等の Workers 固有ヘルパー |
| Node.js（22.12+） | `@hono/node-server` | HTTP サーバー起動 `serve()`、`serveStatic()` |
| Bun | `@hono/bun` | `serveStatic()`、`upgradeWebSocket()` |
| Deno | `@hono/deno` | `serveStatic()`、`upgradeWebSocket()` |
| Vercel | `@hono/vercel` | `handle()` アダプター |
| AWS Lambda / Lambda@Edge | `@hono/aws-lambda` / `@hono/lambda-edge` | Lambda イベント変換 `handle()` |
| Netlify | `@hono/netlify` | Netlify Functions アダプター |
| Service Worker | `@hono/service-worker` | `fire(app)` |

:::message
`hono/cloudflare-pages` は v5 で廃止されました。Cloudflare 公式の推奨に従い、Cloudflare Workers（静的配信が必要な場合は Workers Static Assets）を使用します。`hono/adapter`（`env()` と `getRuntimeKey()`）は引き続き `hono` 本体に残っています。
:::

## ランタイムごとのエントリーポイント

アプリケーション本体を `src/app.ts` に閉じ込めれば、各ランタイム向けのエントリーポイントは数行で書けます。

### Cloudflare Workers

```ts:src/entry-workers.ts
import { createApp } from './app';
import { createD1TaskRepository } from './repositories/d1-task-repository';

export default {
  fetch(request: Request, env: CloudflareBindings, ctx: ExecutionContext) {
    const app = createApp({
      taskRepo: createD1TaskRepository(env.DB),
      jwtSecret: env.JWT_SECRET,
    });
    return app.fetch(request, env, ctx);
  },
};
```

### Node.js（22.12 以上・ESM）

```ts:src/entry-node.ts
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createInMemoryTaskRepository } from './repositories/task-repository';

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error('JWT_SECRET is required');
}

const app = createApp({
  taskRepo: createInMemoryTaskRepository(), // 実務では Postgres / SQLite 実装へ差し替え
  jwtSecret,
});

serve({ fetch: app.fetch, port: 3000 }, (info) => {
  console.log(`Server running at http://localhost:${info.port}`);
});
```

### Bun / Deno

```ts:src/entry-deno.ts
import { createApp } from './app';
// ... 依存を組み立てて app を生成
Deno.serve({ port: 3000 }, app.fetch);
```

```ts:src/entry-bun.ts
import { createApp } from './app';
// ... 依存を組み立てて app を生成
export default {
  port: 3000,
  fetch: app.fetch,
};
```

## hono/adapterによる環境変数の共通取得

Handler や Middleware の中で `c.env.JWT_SECRET ?? process.env.JWT_SECRET` のように書くとランタイム知識が漏れます。エントリーポイントから `config` を注入するのが最もきれいですが、どうしても Handler 側から環境変数へ横断アクセスしたい場合は本体に同梱されている `hono/adapter` の `env()` を使います。

```ts
import { env, getRuntimeKey } from 'hono/adapter';

app.get('/runtime', (c) => {
  const { APP_ENV } = env<{ APP_ENV?: string }>(c);
  return c.json({
    runtime: getRuntimeKey(), // 'workerd' | 'node' | 'bun' | 'deno' など
    appEnv: APP_ENV ?? 'development',
  });
});
```

## 移植しやすいHonoアプリを守る3つのルール

1. 暗号化は Node の `crypto` を避けて `crypto.subtle`、ID 生成は `crypto.randomUUID()`、HTTP 通信は `fetch()` と Web 標準 API を優先します。
2. DB・ストレージ・キューは Repository インターフェースの後ろに隠し、`D1Database` や `fs` を Service や Handler へ持ち込みません。
3. 最初から全ランタイム対応を目指さず、まず主戦場（本書では Cloudflare Workers）で堅実に作り、環境差のある部分の境界だけを明確にしておきます。

次章では通常の「1リクエスト1レスポンス」を超えた通信方式である Streaming・SSE・WebSocket を扱います。
