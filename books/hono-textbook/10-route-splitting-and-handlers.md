---
title: "ルート分割とHandler設計"
---

エンドポイントが増えてくると、1ファイルにルートを書き続けるのは見通しが悪くなります。Hono でファイルを分割するときに大切なのは、分割しても TypeScript の型推論（特に第16章の Hono RPC）を切らさないことです。ここでは `app.route()`、`createFactory()`、そして Hono v5 で追加された `defineHandler()` の3つの書き方を整理します。

## app.route()とメソッドチェーン

機能ごとに小さな `Hono` インスタンスを別ファイルに作り、親アプリへ `app.route()` で合流させます。

```mermaid
flowchart LR
  Main["src/index.ts<br/>basePath('/api')"] --> R1["routes/health.ts<br/>app.route('/health', healthRoute)"]
  Main --> R2["routes/memos.ts<br/>app.route('/memos', memosRoute)"]
```

ここで重要なルールが **メソッドチェーンでルートをつなげること** です。チェーンの戻り値を変数へ代入してエクスポートすると、全ルートの型情報が1つの型にまとまります。

```ts
// src/routes/memos.ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '../validate';

const createSchema = z.object({ title: z.string().min(1) });

export const memosRoute = new Hono()
  .get('/', (c) => c.json({ items: [] }))
  .post('/', validate('json', createSchema), (c) => {
    return c.json({ title: c.req.valid('json').title }, 201);
  });
```

親ファイルでも同じくチェーンで登録し、末尾の型を `export type AppType = typeof app` として公開します。

```ts
// src/index.ts
import { Hono } from 'hono';
import { memosRoute } from './routes/memos';

const app = new Hono()
  .basePath('/api')
  .get('/health', (c) => c.json({ status: 'ok' }))
  .route('/memos', memosRoute);

export type AppType = typeof app;
export default app;
```

:::message
`app.get(...)` をチェーンせず行を分けて書くと、実行時は問題なく動いても `typeof app` にルート型が蓄積されません。Hono RPC を使うアプリではチェーン記述を徹底します。
:::

## createFactory()でHandlerを切り出す

ルートファイルから Handler 関数だけを別ファイルへ移したいとき、普通の関数 `(c: Context) => ...` と書くとパスパラメータや `c.req.valid()` の型が失われます。そこで `hono/factory` の `createFactory()` を使います。

```ts
import { createFactory } from 'hono/factory';
import { z } from 'zod';
import { validate } from '../validate';

const factory = createFactory();
const schema = z.object({ title: z.string().min(1) });

export const createMemoHandlers = factory.createHandlers(
  validate('json', schema),
  (c) => {
    const { title } = c.req.valid('json'); // 型推論が効く
    return c.json({ title }, 201);
  },
);
```

ルート側では `app.post('/', ...createMemoHandlers)` と展開するだけで、バリデーションと Handler の型を保ったまま分割できます。

## Hono v5のdefineHandler()（実験的機能）

Hono v5 ではルート登録と切り離して型安全な Handler を宣言できる `hono/handler` モジュールが実験的機能（Experimental）として追加されました。Zod などの Standard Schema を直接 `request` や `response` に渡せるのが特徴です。

```ts
import { Hono } from 'hono';
import { defineHandler } from 'hono/handler';
import { z } from 'zod';

const createMemo = defineHandler({
  request: {
    json: z.object({ title: z.string().min(1) }),
  },
  response: {
    201: z.object({ id: z.string(), title: z.string() }),
  },
  handler(c, input) {
    return c.json({ id: crypto.randomUUID(), title: input.json.title }, 201);
  },
});

const app = new Hono().post('/memos', ...createMemo);
```

`defineHandler()` はリクエスト検証だけでなく、レスポンスの型チェックや `defineMiddleware()`、`composeHandlers()`、単体テスト用の `handler.respondWith()` まで一式を備えています。安定運用が最優先のプロジェクトでは `app.route()` + `createFactory()` を基本とし、新しい設計を試したい箇所から `hono/handler` を検討するのが現実的です。

次章では Handler の中が肥大化しないように、HTTP 処理・業務ルール・データ保存を分ける3層構造（Handler・Service・Repository）を学びます。
