---
title: "ルートを分けても型を保つ"
---

第9章ではエディターに `client.memos` と入力すると、呼び出せるメソッドが表示されました。ところがファイルを分けると、`GET /api/memos/42` に応答が返っても、補完の候補から `memos` が消えることがあります。

このときはHonoに登録したルートとTypeScriptが推論した型を別々に調べます。`src/memos.ts` と `src/routes.ts` では、両者の関係が分かるようにメモの保存処理を省いています。

## 親アプリに登録されたパス

```sh
pnpm exec hono routes src/routes.ts
pnpm exec hono request /api/memos/42 src/routes.ts
```

2つ目のコマンドで `{"id":"42"}` が返ります。`/api/memos/42` のパスを3つに分けると、どの部分を親と子のどちらで指定したかが分かります。

| パス | どこで決めたか | 役割 |
| --- | --- | --- |
| `/api` | 親の `basePath('/api')` | API全体の共通部分 |
| `/memos` | 親の `route('/memos', memos)` | メモのルートをまとめる場所 |
| `/42` | 子の `get('/:id', ...)` | 個別のメモのID |

まず、親アプリで共通のパスを指定します。

```ts:src/routes.ts
import { Hono } from 'hono'
import { memos } from './memos.ts'

const app = new Hono()
  .basePath('/api')
  .get('/health', (c) => c.json({ status: 'ok' }))
  .route('/memos', memos)

export type AppType = typeof app
export default app
```

`basePath()` は共通のパスを付けてルートを登録できるアプリを返します。この例では、すべてのパスの先頭に `/api` が付きます。そこに `route('/memos', memos)` で子アプリのルートをまとめて登録します。

親に登録されるのは、`route()` を呼んだ時点で子にあるルートだけです。後から子にルートを追加しても親には反映されないので、先に子のルートを定義します。

## 子アプリに書くパス

`src/memos.ts` の末尾にあるルート定義です。`createMemo` はこの後で見ます。

```ts
export const memos = new Hono()
  .get('/', (c) => c.json({ items: [] }))
  .get('/:id', (c) => c.json({ id: c.req.param('id') }))
  .post('/', ...createMemo)
```

親が `/api/memos` までを指定しているので、子に書くのは `/:id` だけです。子にも `get('/memos/:id', ...)` と書くと、パスは `/api/memos/memos/:id` になります。ファイルをまたぐと見つけにくい間違いなので、冒頭の `hono routes` でアプリ全体のパスを確認しましょう。

```mermaid
flowchart TD
  P["親の共通パス /api"] --> H["GET /health"]
  P --> M["子の登録先 /memos"]
  M --> L["GET /"]
  M --> D["GET /:id"]
  M --> C["POST /"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class P,M primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class L,D,C support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class H neutral
```

## `get()` を呼ぶ前と後の型

次の2例はどちらも `/memos` へのリクエストに応答します。違いは `typeof` で取り出せる型にあります。

```ts
// 1. 登録前の型を持つ変数を使う
const badApp = new Hono()
badApp.get('/memos', (c) => c.json({ items: [] }))
export type BadAppType = typeof badApp // 空のルート型になる

// 2. ルートを登録した後の型を使う
const goodApp = new Hono().get('/memos', (c) => c.json({ items: [] }))
export type GoodAppType = typeof goodApp // '/memos' の型が残る
```

`badApp` の型が決まるのは `new Hono()` を代入した時点です。後から `badApp.get(...)` を呼んでも、すでに宣言した変数の型がルートの追加に合わせて書き換わることはありません。

一方、`get()` の戻り値の型には、追加したパスが含まれます。`const routes = app.get(...)` のように別の変数で受け取った場合は、`typeof routes` を公開します。第18章のRPCクライアントが使うのも、この登録後の型です。

## 検証後の型をハンドラーに伝える

作成処理が長くなり、ハンドラーを別の関数に移したとします。引数 `c` に `Context` と書くだけでは、`c.req.valid('json')` で取得する `title` の型が分からなくなります。

戻り値の型を決めるのは、ハンドラーの直前に登録したバリデーターです。関数の宣言だけではどのバリデーターを使うかが分からないので、`createHandlers()` に検証処理とハンドラーを順に渡します。

```ts
import { Hono } from 'hono'
import { createFactory } from 'hono/factory'
import { validateTitle } from './validation.ts'

const factory = createFactory()
const createMemo = factory.createHandlers(validateTitle, (c) => {
  const { title } = c.req.valid('json')
  return c.json({ id: crypto.randomUUID(), title }, 201)
})
```

`createHandlers()` が返した並びを `.post('/', ...createMemo)` と展開します。第17章で扱う `composeHandlers()` はまとめた1つのハンドラーを返すので、その場合は展開しません。

## 子が200で親が404になる場合

子アプリに後からルートを追加した場合を、小さい例で確かめましょう。次の内容を `src/late.ts` に保存して、`node src/late.ts` を実行します。

```ts:src/late.ts
import { Hono } from 'hono'

const child = new Hono()
const parent = new Hono().route('/api', child)
child.get('/memos', (c) => c.json({ items: [] }))

console.log((await child.request('/memos')).status)
console.log((await parent.request('/api/memos')).status)
```

子に直接送ると200、親に送ると404になります。親が `route()` を呼んだときには、子にルートが1本もなかったからです。

`child.get(...)` の行を `const parent = ...` より上に移し、もう一度実行してみましょう。今度は両方が200になります。

実際の応答と補完の様子を見比べると、どこを調べればよいかが分かります。

| 起きたこと | 先に見る場所 |
| --- | --- |
| 子が200、親が404 | `route()` を呼んだ順番と、親が追加したパス |
| 親も200、型だけ見えない | `typeof` で参照している変数がどの時点のものか |
| 正しいパスに送っても400 | 子のバリデーターと、送ったデータの形式 |

この例で404を直すには、行の入れ替えだけで十分です。型も共有したい場合は、`const child = new Hono().get(...)` のように登録後の型を残します。

## 練習　親アプリからメモを取得する

分割した後のルートを、`testClient()` から呼んでみます。パスのどの部分がプロパティになるかを予想してから、`test/routes.test.ts` に次を保存しましょう。

```ts
import { testClient } from 'hono/testing'
import { expect, it } from 'vitest'
import app from '../src/routes.ts'

it('親からメモの詳細を開ける', async () => {
  const client = testClient(app)
  const res = await client.api.memos[':id'].$get({ param: { id: '42' } })
  expect(await res.json()).toEqual({ id: '42' })
})
```

`pnpm exec vitest run test/routes.test.ts` を実行します。親の `basePath` を `/v1` に変更した場合は、どこを書き換えればよいでしょうか。

:::details 解答

`client.api.memos` を `client.v1.memos` に変更します。子の `/:id` はそのままです。書き換える前に型チェックを実行すると、古いパスを使っている箇所を見つけられます。

サンプル全体の型を調べるときは、第12章の `pnpm types` を実行した後で `pnpm check` を実行してください。

確認後は `src/routes.ts` を `basePath('/api')` に、`test/routes.test.ts` を `client.api.memos` に戻し、テストを再実行します。第17章でも `/api/memos` を使います。

:::

[ルートをグループ化する方法](https://hono.dev/docs/api/routing)・[Factoryヘルパー](https://hono.dev/docs/helpers/factory)
