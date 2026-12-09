---
title: "マルチランタイム対応とv5アダプター構成"
---

Hono のアプリ本体は Web 標準 API（`Request` / `Response`）だけで動くため、エントリーポイントを数行差し替えるだけで Cloudflare Workers・Node.js・Bun・Deno・AWS Lambda・Vercel へそのまま展開できます。ここではマルチランタイム設計の基本と、Hono v5 で大きく変わったアダプターパッケージ構成を整理します。

## 1つのapp.tsを複数ランタイムで動かす

アプリ本体（`src/app.ts`）には特定ランタイムの API（Node.js の `fs` や `process` など）を持ち込まず、`export const app = new Hono()...` の形で分離します。

```mermaid
flowchart LR
  App["src/app.ts<br/>純粋な Web 標準 API"] --> CF["Cloudflare Workers<br/>export default app"]
  App --> Node["Node.js<br/>@hono/node-server"]
  App --> Bun["Bun<br/>export default app"]
  App --> Deno["Deno<br/>Deno.serve(app.fetch)"]
```

各ランタイムのエントリーポイントは数行で書けます。

```ts
// Cloudflare Workers / Bun
import { app } from './app';
export default app;

// Node.js（pnpm add @hono/node-server）
import { serve } from '@hono/node-server';
import { app } from './app';
serve({ fetch: app.fetch, port: 3000 });

// Deno
import { app } from './app';
Deno.serve(app.fetch);
```

## 環境変数の安全な読み取り（hono/adapter）

Cloudflare Workers は `c.env`、Node.js は `process.env`、Deno は `Deno.env` と、環境変数の取得方法はランタイムごとに異なります。`hono/adapter` の `env(c)` を使えば、どの環境でも同じ書き方で値を取得できます。

```ts
import { env, getRuntimeKey } from 'hono/adapter';

app.get('/runtime', (c) => {
  const { API_ENV } = env<{ API_ENV?: string }>(c);
  return c.json({
    runtime: getRuntimeKey(), // 'workerd' | 'node' | 'bun' | 'deno' など
    apiEnv: API_ENV ?? 'development',
  });
});
```

## Hono v5で変わったアダプター構成（@hono/* へ分離）

Hono v5 ではコアパッケージを約46%軽量化するため、ランタイム固有のアダプター群が `hono/*` から独立した `@hono/*` パッケージへ移されました。`hono/adapter`（`env` や `getRuntimeKey`）だけは引き続きコアに残っています。

| Hono v4 のインポート | Hono v5 のパッケージ | 備考 |
|---|---|---|
| `hono/cloudflare-workers` | `@hono/cloudflare-workers` | 静的配信や WebSocket など |
| `hono/bun` | `@hono/bun` | `serveStatic` や `upgradeWebSocket` |
| `hono/deno` | `@hono/deno` | `serveStatic` や `upgradeWebSocket` |
| `hono/vercel` | `@hono/vercel` | `handle(app)` |
| `hono/aws-lambda` | `@hono/aws-lambda` | `handle(app)` |
| `hono/netlify` / `hono/service-worker` | `@hono/netlify` / `@hono/service-worker` | `app.fire()` も後者へ移行 |
| `hono/cloudflare-pages` | 廃止（代替なし） | Workers + Static Assets へ移行 |

:::message
Cloudflare Pages 向けアダプター（`hono/cloudflare-pages`）は v5 で削除されました。新規構築では Cloudflare Workers（静的ファイルが必要な場合は Workers Static Assets）を使います。
:::

次章では通常の JSON 応答を越えて、生成 AI の逐次出力やリアルタイム通知に使う Streaming・SSE・WebSocket の実装を学びます。
