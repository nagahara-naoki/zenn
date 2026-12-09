---
title: "Hono RPCと型安全なクライアント連携"
---

バックエンドもフロントエンドも TypeScript で開発しているのに、クライアント側で `fetch('/api/memos')` と文字列で URL を打ち込み、`as Memo[]` と手動で型アサーションし直すのは手間もバグも増えます。サーバー側のフィールド名を1つ変えただけで、クライアントが実行時に気づかないうちに壊れてしまうからです。

Hono に標準搭載されている **Hono RPC（`hono/client`）** を使えば、コード生成ツールを動かさなくても、サーバー側のルート型 `AppType` をそのままクライアントの自動補完と型チェックへ引き継げます。ここでは `hc()` の全主要 API、ステータス別のレスポンス型絞り込み、`InferRequestType` / `InferResponseType`、モノレポでの高速化テクニックまで詳しく学びます。

## Hono RPCの仕組みとバンドルサイズ

Hono RPC は「RPC（Remote Procedure Call）」という名前ですが、裏側の通信は普通の HTTP `fetch` です。TypeScript の `import type` を使ってサーバーの型情報だけをクライアントへ渡し、実行時のクライアントコードへは軽量な `hc`（Hono Client）関数だけが含まれます。

```mermaid
flowchart LR
  S["Server (Hono)<br/>export type AppType = typeof app"] -- "import type のみ<br/>(実行時バンドルに含まれない)" --> C["Client hc(AppType)<br/>パス・引数・戻り値を自動補完"]
  C -- "通常の HTTP fetch" --> S
```

サーバー側の DB コードや Zod スキーマ本体はコンパイル後に消えるため、フロントエンドのバンドルサイズが膨らみません。

## AppTypeが正しく推論される3つの必須条件

サーバー側で次の3点を守ると、クライアント側で完璧な型補完が効きます。

1. メソッドチェーンでルートを連結する（第10章のルール）。
2. Validator（`zValidator` / `validate`）で入力を定義する（これがないとクライアントの `json` / `query` 引数の型が推論されない）。
3. ステータスコードをリテラルで明示する（`c.json(..., 200)`、`c.json(..., 404)` のように書くと、クライアント側でステータスごとの型分岐ができる）。

```ts
// server/src/index.ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './validate';

const createSchema = z.object({ title: z.string().trim().min(1) });
const querySchema = z.object({ q: z.string().optional() });

const app = new Hono()
  .get('/memos', validate('query', querySchema), (c) => {
    return c.json({ items: [{ id: '1', title: 'Hono RPC' }] }, 200);
  })
  .get('/memos/:id', (c) => {
    const id = c.req.param('id');
    if (id === 'missing') {
      return c.json({ error: { code: 'NOT_FOUND', message: '見つかりません' } }, 404);
    }
    return c.json({ id, title: '詳細データ' }, 200);
  })
  .post('/memos', validate('json', createSchema), (c) => {
    return c.json({ id: '2', title: c.req.valid('json').title }, 201);
  })
  .delete('/memos/:id', (c) => c.body(null, 204));

export type AppType = typeof app;
export default app;
```

## hc<AppType>()の主要API詳解

クライアント側では `hono/client` から `hc` をインポートし、ベース URL を渡してクライアントを生成します。

```ts
import { hc } from 'hono/client';
import type { AppType } from '../../server/src/index';

const client = hc<AppType>('https://api.example.com', {
  headers: () => ({
    Authorization: `Bearer ${getAccessToken()}`,
  }),
});
```

`hc()` の第2引数（オプション）には次の設定を渡せます。

| オプション | 役割 | 使いどころ |
|---|---|---|
| `headers` | 全リクエストへ付ける共通ヘッダー（オブジェクトまたは関数） | 動的な `Authorization` トークン付与 |
| `fetch` | 内部で使う `fetch` 関数の差し替え | SSR 時の独自 fetch、テスト時の `app.request.bind(app)` |
| `init` | デフォルトの `RequestInit`（`credentials: 'include'` など） | Cookie を自動送信するクロスオリジン通信 |

### GET・POST・PATCH・DELETE・$url() の呼び出し方

URL パスはプロパティチェーンで辿り、末尾に `$get` / `$post` / `$patch` / `$delete` を呼びます。動的パラメータ `:id` はブラケット記法 `[':id']` で指定します。

```ts
// GET + クエリパラメータ
const listRes = await client.memos.$get({ query: { q: 'Hono' } });

// GET + パスパラメータ
const detailRes = await client.memos[':id'].$get({ param: { id: '1' } });

// POST + JSON ボディ（第2引数で個別リクエストの headers 等も指定可）
const createRes = await client.memos.$post(
  { json: { title: '新しいメモ' } },
  { headers: { 'X-Request-Id': crypto.randomUUID() } },
);

// DELETE
const delRes = await client.memos[':id'].$delete({ param: { id: '1' } });

// URL オブジェクトだけ生成したいとき（リンクや SWR / TanStack Query のキー生成に便利）
const url = client.memos[':id'].$url({ param: { id: '1' } });
```

## res.okとステータスコードによる型絞り込み

1つのルートが `200` と `404` で異なる JSON 構造を返す場合、`res.status` や `res.ok` で分岐すると `await res.json()` の型が自動で絞り込まれます。

```ts
const res = await client.memos[':id'].$get({ param: { id: '1' } });

if (res.status === 404) {
  const err = await res.json(); // { error: { code: string; message: string } }
  console.error(err.error.code);
} else if (res.ok) {
  const memo = await res.json(); // { id: string; title: string }
  console.log(memo.title);
}
```

このようにサーバー側でレスポンスのステータスコードをリテラルで返しておくだけで、クライアント側も `if (res.status === ...)` による安全な網羅分岐ができます。

## InferRequestTypeとInferResponseType

React・Angular・Vue のコンポーネントやフォーム処理、状態管理フックへ API の入出力型を渡したいときは、`hono/client` の型ヘルパーを使います。第2引数にステータスコードを渡すと、成功時だけの型を抜き出せます。

```ts
import type { InferRequestType, InferResponseType } from 'hono/client';

type CreateMemoReq = InferRequestType<typeof client.memos.$post>['json'];
type CreateMemoRes = InferResponseType<typeof client.memos.$post, 201>;
type MemoDetailOk = InferResponseType<typeof client.memos[':id']['$get'], 200>;
```

サーバー側の Zod スキーマや戻り値を変更すると、クライアント側の `CreateMemoReq` や `CreateMemoRes` も即座に追従し、修正漏れがすべてコンパイルエラーとして浮かび上がります。

## 大規模アプリ・モノレポでの型パフォーマンス対策

エンドポイントが50本、100本と増えると、`typeof app` の型が巨大になり、IDE の型補完や `tsc` が重くなることがあります。モノレポで運用するときは次の対策が有効です。

- サブルート単位で型を公開する：`export type MemosAppType = typeof memosRoute` のように機能単位でクライアントを分ける。
- `.d.ts` を事前生成する：サーバーパッケージで `tsc --declaration --emitDeclarationOnly`（TypeScript Project References）を使い、クライアントからはコンパイル済みの型定義だけを参照させる。
- サーバー側の実装をインポートしない：クライアントファイルでは必ず `import type { AppType }` を使い、値としてのインポートを避ける。

## Hono RPCの利点と制約

Hono RPC は「同一チームが管理する TypeScript フロントエンド（SPA・SSR・React Native 等）」には圧倒的な生産性を発揮します。一方で、Swift や Kotlin で書くネイティブアプリ、外部パートナー向け公開 API、ドキュメント UI が必須の案件では TypeScript の型共有が使えません。

次章では多言語クライアントや外部公開に不可欠な OpenAPI 仕様書の自動生成と互換性管理を学び、Hono RPC との併用パターンまで確認します。
