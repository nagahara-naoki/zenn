---
title: "Hono RPCとtestClient()による型共有"
---

フロントエンドから API を呼び出すとき、パス名のタイプミスやレスポンスのフィールド変更に実行時まで気づけないのはよくある悩みです。Hono の **Hono RPC（`hono/client`）** を使うと、コード生成ステップなしでサーバー側のルート型をクライアントへそのまま共有できます。

同じ仕組みをテストへ応用したのが **`testClient()`（`hono/testing`）** です。型がどのようにサーバーからクライアントへ伝わるかを整理し、実践的な呼び出し方と注意点を押さえます。

## サーバーの型がクライアントへ伝わる仕組み

Hono RPC が機能するためには、これまでの章で積み上げてきた3つの要素が噛み合っている必要があります。

```mermaid
flowchart LR
  Schema["1. Zod スキーマ<br/>(zValidator / validate)"] --> Route
  Handler["2. c.json(body, status)<br/>(戻り値の型とステータス)"] --> Route
  Route["3. メソッドチェーン + .route()<br/>export type AppType = typeof app"] -->|"import type のみ"| HC["hc(baseUrl) with AppType<br/>クライアントで補完・型チェック"]
  Route --> TC["testClient(app)<br/>テストで型付き呼び出し"]
```

どれか1つでも欠ける（たとえば `c.req.json()` を手動で読む、メソッドチェーンを切る）と、クライアント側の型推論が弱くなります。第7章・第10章で型推論を大切にしてきたのは、すべてここで活かすためです。なお、Hono RPC はコンパイル時の支援であり、外部クライアントからの不正入力を防ぐ実行時バリデーションは引き続きサーバー側に必須です。

## hc()による型安全なクライアント作成

クライアント側では必ず `import type` で `AppType` だけを取り込みます。値を import するとサーバー専用のコードや依存パッケージがフロントエンドのバンドルに混ざってしまいます。

```ts:client/api.ts
import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import type { AppType } from '../src/app';

export const createApiClient = (baseUrl: string, token?: string) => {
  return hc<AppType>(baseUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
};

// 関数やコンポーネントで使う入出力型もそのまま抜き出せる
type Client = ReturnType<typeof createApiClient>;
export type CreateTaskReq = InferRequestType<Client['tasks']['$post']>;
export type TaskListRes = InferResponseType<Client['tasks']['$get'], 200>;
```

呼び出し側では URL パスやリクエストボディ、クエリ、レスポンスすべてに補完が効きます。

```ts:client/usage.ts
import { createApiClient } from './api';

const client = createApiClient('http://localhost:8787', accessToken);

// 一覧取得（query のキーと型が推論される）
const listRes = await client.tasks.$get({
  query: { completed: 'false', limit: '20', offset: '0' },
});

if (listRes.ok) {
  const data = await listRes.json();
  // data.tasks と data.meta に完全な型が付く
  console.log(data.tasks.length, data.meta.hasMore);
}

// 作成（json のスキーマ違反はコンパイルエラーになる）
const createRes = await client.tasks.$post({
  json: { title: 'RPCから作成' },
});

// 詳細取得・部分更新（動的セグメントは [':id'] でアクセス）
const detailRes = await client.tasks[':id'].$get({
  param: { id: 'task-1' },
});
```

## ステータスコードによるレスポンス型の絞り込み

ハンドラーが成功（`200`）と失敗（`404`）の両方を `c.json(..., status)` で明示して返している場合、`res.status === 200` で分岐すると TypeScript が対応するボディ型へ絞り込んでくれます。

ただし `throw new AppError(...)` のように `app.onError()` 経由で返されるエラーレスポンスは Handler の戻り値型には表れません。そのためクライアント側では `!res.ok` の分岐で共通エラー型 `ErrorResponseBody` として読み取るラッパーを1枚用意しておくと堅牢です。

## testClient()による型安全なテスト

第9章で使った `app.request()` は自由度が高く異常系テスト（不正な JSON やヘッダー欠落）に強い一方、パスやボディは文字列ベースです。`testClient()` を使うと、Hono RPC と同じ型付きインターフェースのままメモリ上でテストを実行できます。

```ts:test/tasks-rpc.test.ts
import { testClient } from 'hono/testing';
import { describe, expect, test } from 'vitest';
import { createApp } from '../src/app';

describe('Tasks RPC testClient', () => {
  test('型付きクライアントでタスクを作成・取得できる', async () => {
    const app = createApp();
    const client = testClient(app);

    const createRes = await client.tasks.$post({
      json: { title: 'testClientで作成' },
    });
    expect(createRes.status).toBe(201);

    const created = await createRes.json();
    expect(created.task.title).toBe('testClientで作成');
  });
});
```

実務では `testClient(app)` を正常系や仕様変更の確認（API の形を変えたときにテストのコンパイル失敗で即座に気づける）に使い、意図的に壊れた JSON・不正な `Content-Type`・未定義ルートなどの異常系テストに `app.request()` を使い分けます。

## 大規模プロジェクトでの型パフォーマンス対策

エンドポイントが数十〜百を超えるモノレポでは、`typeof app` の型推論が重くなり IDE の補完が遅くなることがあります。巨大な単一 `AppType` を避けて `hc<typeof tasksRoute>('/tasks')` のように機能単位でクライアントを分ける方法と、モノレポ内で TypeScript Project References（`composite: true`）を有効にして事前に出力した型宣言（`.d.ts`）を参照する方法が有効です。

次章では TypeScript 以外のクライアントや外部パートナーへ API 仕様を共有するための OpenAPI と互換性設計を学びます。
