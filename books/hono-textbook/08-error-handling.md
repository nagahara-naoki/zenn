---
title: "一貫したAPIエラー設計"
---

存在しないタスクへのアクセス、入力値の不備、認証エラー、データベース障害など、API にとって失敗は日常的に起きます。ルートごとに `{ message: '...' }` や `{ error: '...' }` やプレーンテキストと形がばらつくと、クライアント側はエラー処理をまともに書けません。

本書全体で使い続ける単一のエラーレスポンス形式を決め、`AppError`、`HTTPException`、`app.notFound()`、`app.onError()` を組み合わせてエラー処理を集約します。

## 想定内エラーと想定外エラー

エラー設計の出発点は仕様として起こり得るエラー（4xx）と、サーバー側のバグや障害（5xx）を分けることです。

| 分類 | 代表的なステータス | 例 | クライアントへの見せ方 |
|---|---|---|---|
| 想定内（4xx） | `400` / `401` / `403` / `404` / `409` / `422` | 入力不正、未認証、権限不足、リソース不在、メール重複 | 原因を特定できる `code` と短い `message` を返す |
| 想定外（5xx） | `500` / `503` | バグ、DB 障害、外部通信失敗、未処理例外 | 詳細はサーバーログのみへ出し、クライアントには一般的な 500 を返す |

本番レスポンスにスタックトレースや SQL 文を含めてはいけません。内部構造やファイルパスが露出し、攻撃の手がかりになります。

## 統一エラーレスポンスの形式

本書ではすべてのエラーレスポンスを次の JSON 構造に統一します（第7章で作ったバリデーションエラーも同じ形です）。

```json
{
  "error": {
    "code": "TASK_NOT_FOUND",
    "message": "Task not found",
    "details": []
  }
}
```

`error.code` はクライアントのプログラムが分岐に使う安定した識別子、`error.message` は人間が読む説明文（文言は後から改善しても `code` が変わらなければ互換性を保てます）、`error.details` は入力エラーのフィールド一覧など必要なときだけ付ける詳細情報です。

## AppErrorと共通ヘルパー

エラー型とレスポンス生成関数を `src/errors.ts` へ切り出します。

```ts:src/errors.ts
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'ROUTE_NOT_FOUND'
  | 'TASK_NOT_FOUND'
  | 'USER_ALREADY_EXISTS'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'HTTP_ERROR'
  | 'INTERNAL_SERVER_ERROR';

export type ErrorResponseBody = {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
};

export const createErrorResponse = (
  code: ErrorCode,
  message: string,
  details?: unknown,
): ErrorResponseBody => {
  return {
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
    },
  };
};

export class AppError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
```

`ContentfulStatusCode` をステータス型に使うと、`c.json(..., err.status)` へそのまま渡しても TypeScript の型エラーが出ません。

## app.onError()とapp.notFound()による集約

Handler や Service の中で想定内エラーが起きたら `throw new AppError(...)` と投げ、すべてのエラー変換を `app.onError()` に集約します。未定義ルートへのアクセスは `app.notFound()` で受け止めます。

```mermaid
flowchart TD
  Req["Handler / Middleware / Service"] --> A["throw new AppError(...)"]
  Req --> B["throw new HTTPException(...)<br/>(jwt() や bodyLimit() 等)"]
  Req --> C["予期しない例外 / 非Error値のthrow<br/>(v5では Error にラップされ err.cause へ)"]
  A --> OnError["app.onError(err, c)"]
  B --> OnError
  C --> OnError
  OnError --> JSON["統一 JSON レスポンス<br/>{ error: { code, message, details? } }"]
```

```ts:src/error-handlers.ts
import type { ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { AppError, createErrorResponse } from './errors';

export const notFoundHandler: NotFoundHandler = (c) => {
  return c.json(
    createErrorResponse('ROUTE_NOT_FOUND', 'Route not found'),
    404,
  );
};

export const errorHandler: ErrorHandler = (err, c) => {
  if (err instanceof AppError) {
    return c.json(
      createErrorResponse(err.code, err.message, err.details),
      err.status,
    );
  }

  if (err instanceof HTTPException) {
    const code =
      err.status === 401
        ? 'UNAUTHORIZED'
        : err.status === 403
          ? 'FORBIDDEN'
          : 'HTTP_ERROR';
    return c.json(createErrorResponse(code, err.message), err.status);
  }

  console.error('Unhandled error:', {
    name: err.name,
    message: err.message,
    cause: err.cause,
    stack: err.stack,
  });

  return c.json(
    createErrorResponse('INTERNAL_SERVER_ERROR', 'Internal Server Error'),
    500,
  );
};
```

Hono 組み込みの `jwt()` や `bodyLimit()`、そして `c.req.json()` の JSON パース失敗などは `HTTPException` をスローします。`err instanceof HTTPException` を処理しておくことで、組み込み Middleware が起こすエラーも同じ JSON 形式に揃えられます。

:::message
Hono v5 では、Handler や Middleware から文字列やプレーンオブジェクトなど `Error` 以外の値が `throw` された場合も、**自動的に `Error` にラップされて `app.onError()` へ渡されます**（v4 では `app.fetch()` の外へ素抜けしていました）。元の値は `err.cause` から参照できます。
:::

## アプリケーションへの登録

`src/index.ts` に `notFoundHandler` と `errorHandler` を登録すると、各 Handler は成功パスと `throw new AppError(...)` だけを書けばよくなります。

```ts:src/index.ts
import { Hono } from 'hono';
import { AppError } from './errors';
import { errorHandler, notFoundHandler } from './error-handlers';

export const app = new Hono();

app.notFound(notFoundHandler);
app.onError(errorHandler);

app.get('/tasks/:id', (c) => {
  const id = c.req.param('id');
  const task = tasks.find((item) => item.id === id);

  if (!task) {
    throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
  }

  return c.json({ task });
});
```

存在しないタスク（`TASK_NOT_FOUND`）と存在しない URL（`ROUTE_NOT_FOUND`）は同じ `404` でも原因がまったく異なります。エラーコードを分けておくと、クライアントやログ調査で瞬時に切り分けられます。

## 避けたいエラー処理

空の `catch` で `return c.json({ ok: false })` のように 200 OK として失敗を握りつぶすと、監視にもクライアントのエラー処理にも引っかかりません。また、`app.onError()` が受け止められる例外まで各 Handler に個別の `try / catch` を書くとコードが冗長になり、エラー形式が崩れやすくなります。

次章から第3部に入ります。ここまで学んだ Routing、Zod 検証、統一エラー設計を組み合わせてインメモリ版のタスク CRUD API を完成させ、`app.request()` による自動テストで安全網を張ります。
