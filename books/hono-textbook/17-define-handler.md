---
title: "同じメモ作成APIをdefineHandler()で書く"
---

メモを作成したのに、返ってきたIDが空文字だったらどうなるでしょうか。第10章ではリクエストの入力を検証し、`c.json()` で応答を作りました。Hono v5の `defineHandler()` を使うと、**アプリが返す値**にも条件を指定できます。

`defineHandler()` はv5.0.1では実験的な機能です。第16章までのアプリはそのままにして、別のファイルで同じメモ作成のリクエストを試します。

## 成功時と失敗時の応答を比べる

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)で、次の2つを実行します。第10章のアプリには `/api` が付いています。

```sh
pnpm exec hono request /api/memos src/routes.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":" 買い物 "}'
pnpm exec hono request /memos src/handler.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":" 買い物 "}'
```

どちらもステータスは201で、本文には `id` と `title` が入ります。`id` は実行ごとに変わりますが、タイトルはどちらも前後の空白を取り除いた値です。

次に、両方のコマンドでタイトルを空白だけの `" "` に変えます。どちらも400になりますが、返ってくる本文は異なります。

| 着目する値 | 第10章の `createHandlers()` | この章の `defineHandler()` |
| --- | --- | --- |
| 成功したときの本文 | `id` と `title` | `id` と `title` |
| 空白だけのタイトル | `error.code` が `INVALID_TITLE` | `error` が `Validation failed`。`issues` に検証の詳細 |
| どこで失敗を決めるか | `zValidator()` に渡した関数 | 入力スキーマとヘルパーの既定の応答 |

既存のクライアントが `error.code` を読んでいる場合、同じ400でも画面の表示が変わります。移行を検討するときは、失敗するリクエストも先に1件用意しておくと、この違いに気づけます。

## 入力と出力のスキーマ

`src/handler.ts` の上半分です。`memoInput` は第6章と同じスキーマを読み込んでいます。

```ts
import { Hono } from 'hono'
import { defineHandler } from 'hono/handler'
import { z } from 'zod'
import { memoInput } from './validation.ts'

const output = memoInput.extend({ id: z.string().min(1) })
export const createMemo = defineHandler({
  json: memoInput,
  response: output,
})((c, { json }) => {
  c.status(201)
  return { id: crypto.randomUUID(), title: json.title }
})
```

`defineHandler` に続く1組目の括弧には検証の条件を、2組目には実行する関数を渡します。リクエストが届くと、次の順に処理が進みます。

1. `json: memoInput` が本文を調べます。タイトルの前後の空白を取り除き、長さが1〜100に収まる場合に先へ進みます。
2. 関数の第2引数に、検証後の `json` が入ります。`c.status(201)` でステータスを指定し、IDを加えたオブジェクトを返します。
3. `response: output` がそのオブジェクトを調べます。`title` に加えて空でない `id` があると、検証後の値がJSONになります。

たとえば `" 買い物 "` を送った場合、関数が受け取る `json.title` はすでに `"買い物"` です。`c.req.json()` で元の入力を読み直さずに、そのまま使えます。

### 出力の検証に失敗したときの500

空のタイトルを送ったのは利用者ですが、空のIDを作ったのはサーバーです。同じ `min(1)` で検出できるエラーでも、入力と出力のどちらに問題があるかでステータスは変わります。

次のテストは意図的に空のIDを返します。`test/examples.test.ts` の抜粋です。

```ts
it('出力が合わないときは500を返す', async () => {
  const app = new Hono().get('/', defineHandler({
    response: z.object({ id: z.string().min(1) }),
  })(() => ({ id: '' })))
  expect((await app.request('/')).status).toBe(500)
})
```

空文字の `''` も文字列なので、`id` に返しても型エラーにはなりません。ところが実行時には長さの条件を満たさず、500になります。出力の検証に失敗した場合、既定の応答には検証の詳細が含まれません。

```sh
pnpm exec vitest run test/examples.test.ts -t '出力が合わない'
```

出力の検証で分かるのは、指定した形式を満たすかどうかです。同じIDを2回発行しても、保存していないメモを返しても、形式が正しければ検証に成功します。実際に保存されたかは第9章のように別のリクエストで読み直して確かめます。

## 同じ配列から一覧と件数を返す

`src/handler.ts` の残りを読みます。`load` は説明のために1件の固定データを返します。この章のPOSTは保存を行わないため、実行してもこの一覧は増えません。

```ts
const load = defineHandler(() => [{ title: '買い物' }])
export default new Hono()
  .post('/memos', createMemo)
  .get('/memos', load)
  .get('/count', load.respondWith((c, items) => c.text(String(items.length))))
```

```sh
pnpm exec hono request /memos src/handler.ts
pnpm exec hono request /count src/handler.ts
```

`/memos` は配列をJSONで返します。`/count` は同じ配列の件数を `text/plain` で返すので、本文は `1` です。

応答の作り方を変えるのが `respondWith()` です。`Context` と処理結果を受け取って `Response` を作る関数を渡します。リクエストの送信にはCLIや `app.request()` を使います。

### 戻り値と応答の形式

`response` を指定しないときは、関数の戻り値によって応答が変わります。

| 戻り値 | 応答 |
| --- | --- |
| オブジェクトや配列 | JSON |
| 文字列やJSX | HTML |
| `null` または `undefined` | 204、本文なし |
| 自分で作った `Response` | その応答を使用 |

`/count` で文字列の `'1'` をそのまま返すと、画面には同じ数字が見えても、応答はHTMLになります。呼び出し側がプレーンテキストを期待するなら、例のように `c.text()` で形式を指定します。

## ハンドラーのまとめ方とRPCの型

第10章の `factory.createHandlers()` は配列を返すので、ルートに渡すときに `...` で展開しました。

`hono/handler` の `composeHandlers()` は複数のミドルウェアと最後の処理を1つのハンドラーにまとめます。最後の関数は従来と同じく `Response` を返します。こちらも実験的な機能です。

Hono RPCを使う場合は型の違いにも注意してください。`c.status(201)` で実際のステータスは201になりますが、RPCが参照する型には201という値が残りません。クライアントで201のときの本文を型から取り出すには、`c.json(memo, 201)` のように戻り値にステータスを含めます。

### 練習　書き換え前後のテスト

どちらも201を返し、空でないIDと前後の空白を除いたタイトルが得られました。これだけで実装を差し替えてよいでしょうか。

:::details 解答

空白だけの入力を送り、既存の呼び出し側が期待するエラーの形も確かめます。また、成功を201で判定するクライアントがあれば、その型チェックも実行します。HTTPのステータス、本文の形、TypeScriptで見える型はそれぞれ別に確認できます。

:::

実際にステータスで型を絞り込む例は第18章で扱います。

[Handler Helperの仕様と実験的なAPI](https://hono.dev/docs/helpers/handler)
