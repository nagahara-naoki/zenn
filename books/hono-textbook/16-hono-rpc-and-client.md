---
title: "Hono RPCと型安全なクライアント連携"
---

バックエンドとフロントエンドを両方 TypeScript で書くなら、API のパス・リクエスト形式・レスポンス型を二度書きしたくありません。Hono RPC（`hono/client`）を使うと、コード生成ステップなしでサーバーの型定義をそのままクライアントへ共有できます。

## 型共有の仕組み

サーバー側がメソッドチェーンで組み立てた `AppType` をエクスポートし、クライアント側が `hc<AppType>()` へ渡すだけで、エンドポイントのパス・クエリ・JSON ボディ・戻り値の型が自動補完されます。

```mermaid
flowchart LR
  S["Server (Hono)<br/>export type AppType = typeof app"] -- "型だけを参照<br/>(実行時バンドルに含まれない)" --> C["Client hc(AppType)<br/>パス・引数・戻り値を自動補完"]
  C -- "通常の fetch 通信" --> S
```

実行時にクライアントへ含まれるのは軽量な `hc` 関数だけで、サーバーの実装コードや Zod スキーマ本体はバンドルされません。

## サーバーとクライアントの最小構成

まずサーバー側でルートをメソッドチェーンでつなぎ、`AppType` を公開します。

```ts
// server.ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './validate';

const createSchema = z.object({ title: z.string().min(1) });

const app = new Hono()
  .get('/memos', (c) => c.json({ items: [{ id: '1', title: 'Hello' }] }))
  .post('/memos', validate('json', createSchema), (c) => {
    return c.json({ id: '2', title: c.req.valid('json').title }, 201);
  });

export type AppType = typeof app;
export default app;
```

次にクライアント側で `hc<AppType>()` を生成します。パス名やフィールド名を打ち間違えるとコンパイル時にすぐエラーになります。

```ts
// client.ts
import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import type { AppType } from './server';

const client = hc<AppType>('http://localhost:8787');

const res = await client.memos.$post({ json: { title: 'Hono RPC' } });
if (res.ok) {
  const created = await res.json(); // { id: string; title: string }
  console.log(created.id, created.title);
}

// フォームやフック用に型だけ抜き出すこともできる
type CreateInput = InferRequestType<typeof client.memos.$post>['json'];
type CreateResult = InferResponseType<typeof client.memos.$post, 201>;
```

`hc` の第2引数には共通ヘッダー（`Authorization` など）やカスタム `fetch` 関数を渡せます。テスト時に `hc<AppType>('http://localhost', { fetch: app.request.bind(app) })` と書けば、サーバーを起動せずにクライアント経由の結合テストも動かせます。

## 運用でつまずかないためのポイント

Hono RPC をチーム開発で快適に使い続けるには、次の3点を意識します。

- ルート定義は必ずメソッドチェーンで連結し、ステータスコードごとに異なるレスポンス型を返す場合は `c.json(..., 200)` / `c.json(..., 404)` のようにリテラルでステータスを明示します。
- ルート数が増えて型チェックが重くなったら、機能ごとのサブルート単位で型を分割するか、サーバーパッケージで `tsc --declaration` により `.d.ts` を事前出力すると IDE の補完速度が保てます。
- TypeScript 以外のクライアント（Swift・Kotlin・他社システムなど）へ公開する API では、Hono RPC ではなく次章の OpenAPI を選びます。

次章では外部公開や多言語クライアント連携に欠かせない OpenAPI 仕様書の自動生成と、後方互換性の守り方を学びます。
