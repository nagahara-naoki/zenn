---
title: "OpenAPIによる仕様公開と互換性"
---

前章の Hono RPC はサーバーとクライアントの両方が TypeScript（特に同じモノレポ内）にあるときに大きな効果を発揮します。しかし現実のプロジェクトでは iOS / Android アプリ、Python や Go のサービス、外部パートナーなど、TypeScript の型を直接共有できない相手からも API が呼ばれます。

言語に依存しない API の設計図である **OpenAPI** を Hono から自動生成する方法と、公開した API の後方互換性を守る考え方を整理します。

## Hono RPCとOpenAPIの使い分け

Hono RPC と OpenAPI は共有する相手と目的が異なります。

```mermaid
flowchart LR
  API["Hono API 実装"] -->|"TypeScript モノレポ内"| RPC["Hono RPC (AppType)<br/>ビルド不要・即座に補完"]
  API -->|"外部公開・他言語・仕様書"| OAS["OpenAPI JSON (/openapi.json)"]
  OAS --> Docs["Scalar (/docs)<br/>ブラウザ上で閲覧・試打"]
  OAS --> Gen["openapi-typescript 等<br/>他言語クライアント生成"]
```

| 観点 | Hono RPC | OpenAPI |
|---|---|---|
| 主な対象 | 自社の TypeScript フロントエンド | 他言語、モバイル、外部開発者、仕様レビュー |
| 成果物 | TypeScript の型（`AppType`） | JSON / YAML の標準仕様書 |
| ドキュメント UI | 別途必要 | Scalar や Swagger UI でそのまま画面化できる |

## @hono/zod-openapiとScalarの導入

Hono 公式パッケージ群では Zod スキーマから OpenAPI 仕様を生成できる `@hono/zod-openapi` と、モダンなドキュメント UI を表示できる `@scalar/hono-api-reference` の組み合わせが定番です。

```sh
pnpm add @hono/zod-openapi @scalar/hono-api-reference
```

OpenAPI 用の拡張メソッド `.openapi()` を使うため、`z` は `@hono/zod-openapi` からインポートします。

```ts:src/openapi/schemas.ts
import { z } from '@hono/zod-openapi';

export const TaskSchema = z
  .object({
    id: z.string().openapi({ example: 'task_01' }),
    title: z.string().openapi({ example: 'OpenAPI仕様を公開する' }),
    completed: z.boolean().openapi({ example: false }),
    createdAt: z.iso.datetime().openapi({ example: '2026-12-08T10:00:00.000Z' }),
    updatedAt: z.iso.datetime().openapi({ example: '2026-12-08T10:00:00.000Z' }),
  })
  .openapi('Task');

export const CreateTaskBodySchema = z
  .object({
    title: z.string().trim().min(1).max(100).openapi({
      example: '仕様書をレビューする',
    }),
  })
  .openapi('CreateTaskBody');

export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
      message: z.string().openapi({ example: 'Invalid request' }),
    }),
  })
  .openapi('ErrorResponse');
```

## createRoute()とOpenAPIHono

`OpenAPIHono` は通常の `Hono` を拡張したクラスです。`createRoute()` でリクエストとレスポンスの仕様を宣言し、`app.openapi(route, handler)` に渡すと、実行時バリデーション・Handler 内の型推論・`/openapi.json` の出力が1つの定義から同時に生成されます。

```ts:src/openapi/app.ts
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { Scalar } from '@scalar/hono-api-reference';
import { createErrorResponse } from '../errors';
import {
  CreateTaskBodySchema,
  ErrorResponseSchema,
  TaskSchema,
} from './schemas';

const createTaskRoute = createRoute({
  method: 'post',
  path: '/tasks',
  tags: ['Tasks'],
  summary: 'タスクを作成する',
  request: {
    body: {
      required: true,
      content: {
        'application/json': { schema: CreateTaskBodySchema },
      },
    },
  },
  responses: {
    201: {
      description: '作成されたタスク',
      content: { 'application/json': { schema: TaskSchema } },
    },
    422: {
      description: 'バリデーションエラー',
      content: { 'application/json': { schema: ErrorResponseSchema } },
    },
  },
});

export const openapiApp = new OpenAPIHono({
  // 検証失敗時も第8章で決めた統一エラー形式を返す
  defaultHook: (result, c) => {
    if (!result.success) {
      return c.json(
        createErrorResponse('VALIDATION_ERROR', 'Invalid request', {
          issues: result.error.issues,
        }),
        422,
      );
    }
  },
});

openapiApp.openapi(createTaskRoute, (c) => {
  const input = c.req.valid('json');
  const now = new Date().toISOString();

  return c.json(
    {
      id: crypto.randomUUID(),
      title: input.title,
      completed: false,
      createdAt: now,
      updatedAt: now,
    },
    201,
  );
});

// OpenAPI JSON と Scalar ドキュメントを公開
openapiApp.doc('/openapi.json', {
  openapi: '3.1.0',
  info: { title: 'Hono Task API', version: '1.0.0' },
});

openapiApp.get(
  '/docs',
  Scalar({ url: '/openapi.json', pageTitle: 'Hono Task API Reference' }),
);
```

`request.body` に **`required: true`** を明示する点に注意してください。これを省略すると、OpenAPI 仕様上ボディが任意扱いになり、空リクエストが通ってしまうことがあります。

:::message
既存の `new Hono()` アプリを大きく書き換えずに OpenAPI を後から足したい場合や、Zod 以外の Standard Schema（Valibot / ArkType）を使いたい場合は、ミドルウェア形式で導入できるコミュニティ製パッケージ `hono-openapi` も有力な選択肢です。
:::

## 公開後のAPI互換性ルール

OpenAPI を公開すると、その仕様を前提にクライアントが実装されます。仕様を変更するときは既存クライアントが壊れるか（破壊的変更か）を必ず判定します。

| 変更内容 | 互換性 | 対応方針 |
|---|:---:|---|
| レスポンスに新しい任意フィールドを追加する | 後方互換あり | そのまま追加してよい |
| リクエストに任意パラメータを追加する | 後方互換あり | デフォルト値を用意して追加する |
| レスポンスのフィールド名を変更・削除・型変更する | 破壊的変更 | 新フィールドを併存させ、移行期間を設ける |
| リクエストに必須フィールドを追加する | 破壊的変更 | 任意＋デフォルト値にするか、`/v2/...` を切る |
| エラーの `error.code` を別名に変える | 破壊的変更 | 既存コードを維持する |

CI で `/openapi.json` のスナップショットを保存し、Pull Request ごとに差分をレビューできるようにしておくと、意図しない破壊的変更をリリース前に確実に止められます。

次章ではここまで Cloudflare Workers を軸に作ってきたアプリを Node.js・Bun・Deno などへ展開するためのマルチランタイムと `@hono/*` アダプター設計を学びます。
