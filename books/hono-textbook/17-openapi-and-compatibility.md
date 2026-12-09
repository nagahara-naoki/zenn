---
title: "OpenAPI生成と互換性管理"
---

前章の Hono RPC は TypeScript 同士の連携に最適ですが、他言語のクライアントや外部パートナーへ API を公開する場面では OpenAPI（Swagger）仕様書が欠かせません。`@hono/zod-openapi` を使って Zod スキーマから仕様書を自動生成する方法と、公開後の互換性ルールを整理します。

## Hono RPCとOpenAPIの使い分け

2つの仕組みは排他ではなく、利用者の範囲で選び分けます。

| 観点 | Hono RPC（`hc`） | OpenAPI（`@hono/zod-openapi`） |
|---|---|---|
| 主な対象 | 同一リポジトリの TS フロントエンド | モバイルアプリ、外部開発者、多言語連携 |
| 導入コスト | 低い（既存 `Hono` のまま） | 中（`createRoute` で仕様を宣言） |
| 仕様書・UI | なし | `/doc` JSON や Swagger UI を自動生成 |

## @hono/zod-openapiによる最小実装

`@hono/zod-openapi` と `@hono/swagger-ui` を導入すると、バリデーション定義がそのまま OpenAPI 3.1 の仕様書になります。

```bash
pnpm add @hono/zod-openapi @hono/swagger-ui
```

```ts
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { swaggerUI } from '@hono/swagger-ui';

const memoSchema = z.object({
  id: z.string().openapi({ example: 'memo-1' }),
  title: z.string().min(1).openapi({ example: '会議メモ' }),
});

const getMemoRoute = createRoute({
  method: 'get',
  path: '/memos/{id}',
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: {
      description: 'メモ詳細',
      content: { 'application/json': { schema: memoSchema } },
    },
  },
});

const app = new OpenAPIHono();
app.openapi(getMemoRoute, (c) => {
  const { id } = c.req.valid('param');
  return c.json({ id, title: '会議メモ' }, 200);
});

app.doc('/doc', { openapi: '3.1.0', info: { title: 'Memo API', version: '1.0.0' } });
app.get('/ui', swaggerUI({ url: '/doc' }));
```

コードとドキュメントを別々に管理すると必ずズレが生じます。Zod スキーマを単一の定義源にしておけば、実装を変えるたびに `/doc` の仕様書も自動で追従します。

```mermaid
flowchart LR
  Z["Zod スキーマ + createRoute"] --> V["実行時バリデーション"]
  Z --> D["/doc (OpenAPI 3.1 JSON)"]
  D --> UI["/ui (Swagger UI)"]
  D --> Gen["他言語クライアント自動生成"]
```

## 公開APIの互換性を壊さないルール

一度公開した API を更新するときは、既存のクライアントが壊れないかを基準に変更を分類します。

- 互換性を保つ変更（そのまま追加可能）：レスポンスへの任意フィールド追加、新しいエンドポイントの追加、オプショナルなクエリパラメータの追加。
- 破壊的変更（バージョン切り替えが必要）：既存フィールドの削除やリネーム、型変更（数値 → 文字列など）、必須パラメータの追加。

破壊的変更を避けられない場合は `/v1/memos` を残したまま `/v2/memos` を並走させ、移行期間を設けてから旧バージョンを廃止します。CI で `/doc` の OpenAPI JSON を出力し、前回リリースとの差分（破壊的変更の有無）を自動検査するとさらに安全です。

次章では 1 つの Hono アプリを Cloudflare Workers だけでなく Node.js・Bun・Deno・Vercel などで動かすマルチランタイム設計と、Hono v5 で再編された `@hono/*` アダプター構成を学びます。
