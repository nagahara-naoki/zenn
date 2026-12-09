---
title: "ルート分割とHandler設計"
---

エンドポイントが5本、10本と増えてくると、1つの `src/index.ts` にすべてのルートを書き並べるのはすぐに限界を迎えます。しかし Hono では単にファイルを分けるだけでは不十分です。Hono のルート定義は **実行時のルーティング表であると同時に、TypeScript の型情報（`AppType`）の蓄積** でもあるため、分け方を間違えると `testClient()` や第16章の Hono RPC の型推論が切れてしまいます。

ここでは型推論を壊さずにファイルを分割する `app.route()`・`app.basePath()`・`createFactory()` の API を詳しく解説し、さらに Hono v5 で実験的に追加された `hono/handler`（`defineHandler()`）の仕組みまで整理します。

## app.route()によるサブルーター結合

Hono でルートを分割する基本は、機能単位（`/health`、`/memos`、`/auth` など）で小さな `Hono` インスタンスを別ファイルに作り、親アプリから `app.route(prefix, subApp)` で合流させる方法です。

```mermaid
flowchart LR
  Main["src/index.ts<br/>basePath('/api')"] --> R1["routes/health.ts<br/>app.route('/health', healthRoute)"]
  Main --> R2["routes/memos.ts<br/>app.route('/memos', memosRoute)"]
  Main --> T["export type AppType = typeof app"]
```

サブルーター側では、先頭プレフィックス（`/memos`）を含めず `/` や `/:id` のように相対パスで定義します。

```ts
// src/routes/memos.ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '../validate';

const createSchema = z.object({ title: z.string().trim().min(1).max(100) });

export const memosRoute = new Hono()
  .get('/', (c) => c.json({ items: [] }))
  .get('/:id', (c) => c.json({ id: c.req.param('id') }))
  .post('/', validate('json', createSchema), (c) => {
    return c.json({ id: crypto.randomUUID(), title: c.req.valid('json').title }, 201);
  });
```

親ファイルでは `app.basePath('/api')` で共通プレフィックスを付け、`app.route()` で子ルートを接続します。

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

これで `GET /api/health`、`GET /api/memos`、`GET /api/memos/:id`、`POST /api/memos` が1つの型 `AppType` として結合されます。サブルーター側にも `/memos` を書いてしまうと `/api/memos/memos` のようにパスが二重になるため、プレフィックスは必ず親側の `.route('/memos', ...)` だけに置きます。

### app.basePath() と app.route() の違い

- `app.basePath('/api')`：新しいプレフィックス付きインスタンスを返し、以降のルート登録すべてに `/api` を自動付与する。バージョン接頭辞（`/api/v1`）の統一に向いている。
- `app.route('/memos', subApp)`：別ファイルで作ったサブルーターを丸ごとマウントし、子ルーターの型を親へ合流させる。

## メソッドチェーンが必要な理由（型推論が壊れる例）

Hono の `.get()` や `.route()` は、新しいルート型を付け足した新しい型付きの `Hono` インスタンスを戻り値として返します。そのためチェーンを切って文を分けると、実行時は問題なく動いても型情報が消えてしまいます。

```ts
// NG: チェーンしていないため typeof app に '/memos' の型が乗らない
const badApp = new Hono();
badApp.get('/memos', (c) => c.json({ items: [] }));
export type BadAppType = typeof badApp; // 空のルート型になる

// OK: チェーンした戻り値を受け取って typeof で型を取り出す
const goodApp = new Hono().get('/memos', (c) => c.json({ items: [] }));
export type GoodAppType = typeof goodApp; // '/memos' の型が完全に残る
```

なお `app.use()` や `app.onError()` のようにルート型へ影響しない設定を先に済ませてから、末尾の `const routes = app.get(...).route(...)` でルートだけをチェーンする書き方なら、型推論を保ったまま見通しも良く保てます。

## createFactory()でHandlerを別ファイルへ切り出す

ルート定義から Handler 関数だけを別ファイルへ分離したいとき、素の関数として切り出すとパスパラメータや `c.req.valid()` の型推論が失われます。

```ts
// NG: Context だけを注釈すると、パスパラメータや valid('json') の型が推論されない
const badHandler = (c: Context) => {
  const id = c.req.param('id'); // パス定義との整合性チェックが効かない
  return c.json({ id });
};
```

この問題を解決するのが `hono/factory` の `createFactory<AppEnv>()` です。`factory.createHandlers()` を使うと、バリデーション Middleware と Handler 本体を組にして型推論を保ったまま別ファイルへ切り出せます。

```ts
// src/handlers/create-memo.ts
import { createFactory } from 'hono/factory';
import { z } from 'zod';
import { validate } from '../validate';

type AppEnv = { Variables: { requestId: string } };
const factory = createFactory<AppEnv>();

const createSchema = z.object({ title: z.string().trim().min(1) });

export const createMemoHandlers = factory.createHandlers(
  validate('json', createSchema),
  (c) => {
    const { title } = c.req.valid('json'); // { title: string } と正確に推論
    return c.json({ title, requestId: c.var.requestId }, 201);
  },
);
```

ルート側ではスプレッド構文で展開するだけで登録できます。

```ts
export const memosRoute = new Hono<AppEnv>().post('/', ...createMemoHandlers);
```

`createFactory()` には他にも `factory.createMiddleware()` と `factory.createApp()` が備わっており、共通の `AppEnv` 型をアプリ全体で使い回したいときに便利です。一方で、従来の MVC フレームワークのように「すべてのハンドラーを `class MemoController` に押し込む」スタイルは Hono の型推論と相性が悪いため、関数ベース＋ `createFactory()` を基本にします。

## Hono v5のhono/handler（defineHandler・Experimental）

Hono v5 では、ルート登録から完全に独立して型安全な Handler と Middleware を宣言できる `hono/handler` モジュールが実験的機能（Experimental）として導入されました。

`defineHandler()` の大きな特徴は次の4点です。

- Standard Schema を直接受け取る：Zod・Valibot・ArkType のスキーマを `request`（`param` / `query` / `json` / `form` / `header` / `cookie` / `body`）へそのまま渡せる（`@hono/zod-validator` 不要）。
- レスポンススキーマも宣言できる：`response: { 201: schema }` と書くことで戻り値の型契約を明示できる。
- プレーンオブジェクト返却や `composeHandlers()`：シンプルな戻り値表現や複数 Middleware の合成に対応。
- `handler.respondWith()` による単体テスト：`Hono` インスタンスへマウントせずに Handler 単体へ直接リクエストを流してテストできる。

```ts
import { Hono } from 'hono';
import { defineHandler, defineMiddleware, composeHandlers } from 'hono/handler';
import { z } from 'zod';

const requireHeader = defineMiddleware({
  request: { header: z.object({ 'x-client': z.string().min(1) }) },
  async handler(c, input, next) {
    c.header('x-echo-client', input.header['x-client']);
    await next();
  },
});

const createMemo = defineHandler({
  request: {
    json: z.object({ title: z.string().trim().min(1).max(100) }),
  },
  response: {
    201: z.object({ id: z.string(), title: z.string() }),
  },
  handler(c, input) {
    return c.json({ id: crypto.randomUUID(), title: input.json.title }, 201);
  },
});

const app = new Hono().post('/memos', ...composeHandlers(requireHeader, createMemo));
```

単体テストでは次のようにアプリを作らず直接呼び出せます。

```ts
const res = await createMemo.respondWith(
  new Request('http://localhost/memos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'v5 Handler' }),
  }),
);
```

### 従来の書き方とdefineHandler()の使い分け

`hono/handler` はまだ Experimental 扱いのため、安定運用を最優先するプロジェクトでは `app.route()` ＋ `zValidator` ＋ `createFactory()` を主軸にしつつ、独立テストしたい箇所や新しい実験プロジェクトから `defineHandler()` を取り入れていくのが現実的です。

## 見通しのよいディレクトリ構成の目安

小〜中規模の API では、次のような浅いディレクトリ構成が迷いにくくおすすめです。

```text
src/
├── index.ts          # 本番エントリーポイント（export default app / AppType）
├── app.ts            # createApp() で Middleware・エラー・ルートを組み立て
├── routes/           # 機能ごとのサブルーター（memos.ts, auth.ts）
├── services/         # 業務ロジック（次章）
├── repositories/     # データ永続化（次章・第12章）
└── lib/              # errors.ts, validate.ts などの共通部品
```

次章ではこの構成のうち、HTTP 処理・業務ルール・データ保存を明確に分離する Handler・Service・Repository の責務分離を学びます。
