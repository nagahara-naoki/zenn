---
title: "OpenAPI生成と互換性管理"
---

前章の Hono RPC は TypeScript 同士の連携では抜群に快適ですが、Swift / Kotlin のモバイルアプリ、Python / Go のバックエンド、あるいは外部パートナーへ API を公開する場面では言語に依存しない契約書が欠かせません。その業界標準が **OpenAPI** です。

ここでは Hono RPC と OpenAPI の使い分け、`@hono/zod-openapi`（`OpenAPIHono`・`createRoute()`・`app.openapi()`・`app.doc()`）の詳しい API、認証スキームの記述と Swagger UI / Scalar 表示、そして公開後にクライアントを壊さないための互換性管理とバージョニングを学びます。

## Hono RPCとOpenAPIの使い分けと併用

2つのアプローチは対立するものではなく、クライアントの種類に応じて使い分けます。

| 観点 | Hono RPC（`hc`） | OpenAPI（`@hono/zod-openapi`） |
|---|---|---|
| 対象クライアント | 同一モノレポの TypeScript フロントエンド | モバイルアプリ・他言語・外部開発者 |
| 仕様共有の手段 | TypeScript の型（`AppType`） | JSON / YAML 仕様書（`/doc`） |
| ドキュメント UI | なし | Swagger UI や Scalar で自動生成 |
| コード量・導入コスト | 最小（通常の `Hono` のまま） | ルートごとに `createRoute()` でレスポンス仕様も記述 |

実は `OpenAPIHono` も通常の `Hono` を継承しているため、メソッドチェーンで `.openapi()` を連結すれば `export type AppType = typeof app` による Hono RPC と OpenAPI 仕様書生成を同時に使うこともできます。

## @hono/zod-openapiの導入とOpenAPIHono

必要なパッケージを追加します（ドキュメント画面には `@hono/swagger-ui` または `@scalar/hono-api-reference` を選びます）。

```bash
pnpm add @hono/zod-openapi @hono/swagger-ui
```

`OpenAPIHono` のコンストラクタに `defaultHook` を渡しておくと、すべての OpenAPI ルートでバリデーション失敗時のエラー JSON を本書共通の `{ error: { code, message, details } }` へ統一できます。

```ts
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';

const app = new OpenAPIHono({
  defaultHook: (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: '入力内容に誤りがあります',
            details: result.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
        },
        400,
      );
    }
  },
});
```

## createRoute()とapp.openapi()のAPI詳解

`@hono/zod-openapi` からインポートした `z` には `.openapi()` メソッドが拡張されており、スキーマ名やサンプル値（`example`）を仕様書へ出力できます。`createRoute()` でエンドポイントの仕様を宣言し、`app.openapi(route, handler)` で実装を紐づけます。

```ts
const MemoSchema = z
  .object({
    id: z.string().openapi({ example: 'memo-001' }),
    title: z.string().min(1).max(100).openapi({ example: '会議メモ' }),
  })
  .openapi('Memo');

const ErrorSchema = z
  .object({
    error: z.object({ code: z.string(), message: z.string() }),
  })
  .openapi('ErrorResponse');

const createMemoRoute = createRoute({
  method: 'post',
  path: '/memos',
  tags: ['Memos'],
  summary: 'メモを作成する',
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({ title: z.string().trim().min(1).max(100) }),
        },
      },
    },
  },
  responses: {
    201: {
      description: '作成成功',
      content: { 'application/json': { schema: MemoSchema } },
    },
    400: {
      description: '入力エラー',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

app.openapi(createMemoRoute, (c) => {
  const { title } = c.req.valid('json');
  return c.json({ id: crypto.randomUUID(), title }, 201);
});
```

パスパラメータを書くときは通常の Hono の `:id` ではなく、OpenAPI 記法の `/memos/{id}` を使う点が違いです（`request: { params: z.object({ id: z.string().openapi({ param: { name: 'id', in: 'path' } }) }) }` と組み合わせます）。

```mermaid
flowchart LR
  Z["Zod スキーマ + createRoute()"] --> V["実行時バリデーション<br/>(defaultHook で統一エラー)"]
  Z --> D["app.doc('/doc')<br/>OpenAPI 3.1 JSON"]
  D --> UI["Swagger UI / Scalar<br/>対話的な仕様書"]
  D --> Gen["openapi-typescript /<br/>他言語クライアント生成"]
```

## 認証スキーム登録とドキュメントUI配信

Bearer JWT 認証が必要なルートを仕様書へ載せるには、`app.openAPIRegistry.registerComponent()` でセキュリティスキームを登録し、`createRoute()` に `security: [{ BearerAuth: [] }]` を添えます。

```ts
import { swaggerUI } from '@hono/swagger-ui';

app.openAPIRegistry.registerComponent('securitySchemes', 'BearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});

// OpenAPI 3.1 JSON を配信
app.doc('/doc', {
  openapi: '3.1.0',
  info: { title: 'Memo API', version: '1.0.0' },
});

// Swagger UI（モダンな UI が好みなら @scalar/hono-api-reference の Scalar も選択可）
app.get('/ui', swaggerUI({ url: '/doc' }));
```

コードとドキュメントを別々の YAML ファイルで手書き管理すると、実装変更のたびに仕様書が古くなって信用されなくなります。Zod スキーマを単一の定義源にすることで、仕様書とバリデーションと型が常に一致した状態を保てます。

## 公開APIの後方互換性とバージョニング

一度外部へ公開した API は、既存クライアントが動き続ける前提で育てていく必要があります。変更を加えるときは「互換性を保つ変更か、破壊的変更か」を必ず分類します。

| 分類 | 具体的な変更例 | 対応方法 |
|---|---|---|
| 後方互換な変更 | レスポンスへ任意フィールドを追加、新エンドポイント追加、省略可能なクエリ追加 | 既存バージョンのままリリース可能 |
| 破壊的変更 | 既存フィールドの削除・改名、型の変更（`string` → `number`）、必須パラメータ追加、ステータスコードやエラー `code` の変更 | 新バージョン（`/v2/...`）を切って並走させる |

### バージョニングと廃止の進め方

破壊的変更を避けられない場合は、Hono の `basePath('/v1')` と `basePath('/v2')` を使って旧バージョンを残したまま新バージョンを公開します。廃止予定のエンドポイントには `Deprecation: true` や `Sunset` レスポンスヘッダーを付けて移行期限を通知し、十分な移行期間を経てから `/v1` を停止します。

さらに CI で `app.request('/doc')` から OpenAPI JSON を出力し、`oasdiff` などのツールで前回リリースと自動比較すると、意図しない破壊的変更をマージ前に機械的に防げます。

次章では 1 つの Hono アプリを Cloudflare Workers だけでなく Node.js・Bun・Deno・AWS Lambda・Vercel へ展開する **マルチランタイム設計と Hono v5 の `@hono/*` アダプター構成** を学びます。
