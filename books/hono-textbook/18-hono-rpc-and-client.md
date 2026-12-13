---
title: "Hono RPCでクライアントと型を共有する"
---

メモを開く直前に、別の画面でそのメモを削除したとします。取得に成功すれば `title` を表示できますが、404の本文にあるのは `error.code` です。両者を区別せずに `title` を読もうとしたとき、エディターで間違いに気づけるようにします。

Hono RPCを使うと、サーバーのルートで定義した引数や戻り値の型をTypeScriptのクライアントと共有できます。通信には通常のHTTPを使います。ここでは第8章の `src/crud.ts` がサーバー側、`src/rpc.ts` がクライアント側です。

## メモがある場合とない場合の応答

この章から試す方は、[サンプルの準備](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)を済ませ、`examples/hono-v5` で次を実行してください。

```sh
pnpm exec hono request /memos/missing src/crud.ts
pnpm exec vitest run test/examples.test.ts -t 'RPC'
```

1つ目のコマンドでは `data.status` が404、`data.body.error.code` が `MEMO_NOT_FOUND` になります。2つ目のテストではメモを1件作り、作成したIDと存在しないIDの両方で読み込みを試します。

2通りの応答を返すのは、`src/crud.ts` の `GET /memos/:id` です。

```ts
    .get('/memos/:id', (c) => {
      const memo = store.get(c.req.param('id'))
      if (!memo) return c.json(missing, 404)
      return c.json(memo, 200)
    })
```

ハンドラーの中に `return` が2つあります。`c.json(missing, 404)` の戻り値には404とエラー本文の型が、`c.json(memo, 200)` の戻り値には200とメモの型が残ります。このステータスと本文の対応をクライアントでも使えます。

## クライアントを作る

`src/rpc.ts` では `import type` でサーバーの型だけを読み込みます。この行によってブラウザでもサーバー用の `Map` が作られることはありません。

```ts
import { hc } from 'hono/client'
import type { ClientRequestOptions, InferRequestType, InferResponseType } from 'hono/client'
import type app from './crud.ts'

export type AppType = typeof app
export function makeClient(origin: string, options?: ClientRequestOptions) {
  return hc<AppType>(origin, options)
}
```

`typeof app` が表すのは `src/crud.ts` の最後でエクスポートしたアプリの型です。第10章でルートをつないだ結果を変数に残したのは、この型にパスやメソッドが含まれるようにするためでした。

`hc` の第1引数にはAPIの起点となるURLを渡します。たとえば `makeClient('https://api.example.com')` とすれば、`client.memos.$post()` はそのサーバーの `/memos` にPOSTを送ります。

第2引数の `ClientRequestOptions` では共通のヘッダーやテスト用の `fetch` を指定できます。

| 書き方 | リクエストにどう反映されるか |
| --- | --- |
| `client.memos.$get()` | `GET /memos` |
| `client.memos.$post({ json: { title: '買い物' } })` | JSONを付けた `POST /memos` |
| `client.memos[':id'].$get({ param: { id: '42' } })` | `GET /memos/42` |
| `client.memos[':id'].$delete({ param: { id: '42' } })` | `DELETE /memos/42` |

`':id'` はルートに書いたパラメーター名です。実際のIDは `param` に指定します。

URLだけを確認したいときは同じ引数で `$url()` を呼び、戻り値の `href` を見ます。リクエストは送信されません。

### 作成前の入力と作成後のメモ

メモの作成フォームに入力するのはタイトルだけです。IDが分かるのはサーバーから201が返った後です。`src/rpc.ts` では、送信するJSONと受け取る本文を次の2つの型で表します。

```ts
type Client = ReturnType<typeof makeClient>
export type NewMemo = InferRequestType<Client['memos']['$post']>['json']
export type Created = InferResponseType<Client['memos']['$post'], 201>
```

`NewMemo` が送信用の型、`Created` が201のときの本文の型です。`NewMemo` の `title` に空白だけの文字列を渡しても型エラーにはなりません。空白を取り除いた後に文字が残るかどうかは、第6章のようにサーバーで検証する必要があります。

## ステータスで本文の型を絞り込む

`findTitle` は、画面に渡す文字列を選ぶ小さな関数です。404を受け取ったときはエラーコードをそのまま返す例にしています。

```ts
export async function findTitle(client: Client, id: string) {
  const result = await client.memos[':id'].$get({ param: { id } })
  if (result.status === 404) {
    const { error } = await result.json()
    return error.code
  }
  if (result.status !== 200) throw new Error('読み込みに失敗しました')
  const memo = await result.json()
  return memo.title
}
```

先に `result.status` を確かめると、404の分岐では `result.json()` で得た値に `error` があるとTypeScriptが判断できます。200の分岐では `memo.title` を読めます。

ところが `const body = await result.json()` を分岐の前に移すと、`body` の型には2通りの本文が残ります。その後で `result.status` を調べても、すでに取り出した別の変数 `body` の型までは絞り込めません。本文を読む位置を変えて型エラーが出たら、この順序を確かめてください。

### 通信先をテスト用に差し替える

`test/examples.test.ts` では `makeClient` の第2引数にテスト用の `fetch` を指定し、リクエストをテスト内のアプリに渡します。

```ts
it('RPCの応答をステータスで絞り込む', async () => {
  const app = createApp()
  const client = makeClient('http://localhost', { fetch: app.request.bind(app) })
  const json: NewMemo = { title: '買い物' }
  const created = await client.memos.$post({ json })
  if (created.status !== 201) throw new Error('201を期待しました')
  const memo: Created = await created.json()
  expect(await findTitle(client, memo.id)).toBe('買い物')
  expect(await findTitle(client, 'missing')).toBe('MEMO_NOT_FOUND')
  const response = await client.memos[':id'].$get({ param: { id: 'missing' } })
  if (response.status !== 404) throw new Error('404を期待しました')
  expect((await response.json()).error.code).toBe('MEMO_NOT_FOUND')
})
```

クライアントの呼び方は実際に通信するときと同じです。テスト用の `fetch` によって、同じ `app` がPOSTもGETも処理するので、1件目の応答に含まれたIDを次のリクエストで使えます。

## `onError()` の404とルートの型

次の2つの実装を比べます。どちらも `missing` を指定すると404になります。

```ts
const direct = new Hono().get('/memos/:id', (c) => {
  if (c.req.param('id') === 'missing') {
    return c.json({ error: 'not found' }, 404)
  }
  return c.json({ title: '買い物' }, 200)
})

const viaError = new Hono().get('/memos/:id', (c) => {
  if (c.req.param('id') === 'missing') throw new Error('missing')
  return c.json({ title: '買い物' }, 200)
}).onError((_, c) => c.json({ error: 'not found' }, 404))
```

| 実装 | `GET /memos/missing` | ルートの戻り値から推論されるステータス |
| --- | --- | --- |
| `direct` | 404 | 200 または 404 |
| `viaError` | 404 | 200 |

各ルートの戻り値からは、共通の `onError()` が返す内容を推論できません。上の `viaError` は違いを観察するために、あらゆる例外を404にしています。実際のアプリでは、第7章のように予期しない障害と見つからない場合を分けて扱います。

メモが削除されていた場合のように、画面で処理を分けたい結果はルートで明示します。すべてのルートに共通する応答を型に加えたい場合は、公式ガイドの `ApplyGlobalResponse` も選択肢です。型を加える前に、共通処理が実際に返す本文の形式を確認してください。

### 練習　配布した画面にタイトルが出ない場合

エディターで `client.memos` が補完されるのに、配布済みのクライアントが `title` を表示できません。どこを調べますか。

:::details 解答

クライアントをビルドしたときに参照した型と、実際の接続先のアプリが同じバージョンのものかを確かめます。`hc` は届いたJSONを型定義と照合しません。古いサーバーが `name` を返していても、実行時に `title` には変換されません。

接続先のURLと実際の応答を確認し、古いバージョンでも動く必要があれば互換性を保つ期間を設けます。

:::

TypeScriptの型を共有できない相手にAPIを伝える方法は、第19章で扱います。

[Hono RPCの型推論と共通レスポンス](https://hono.dev/docs/guides/rpc)
