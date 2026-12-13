---
title: "OpenAPIで利用者に仕様を伝える"
---

メモAPIを使う別のチームから「タイトルは何文字までですか。入力が不正なときは何が返りますか」と聞かれました。相手はスマートフォンのアプリを作っていて、こちらのTypeScriptを読み込めません。

そこで `src/openapi.ts` から `POST /memos` の仕様書を作ります。タイトルの文字数とエラーの形式を調べ、さらに空白を1文字だけ送ったときの動作を仕様書から予想できるか確かめます。

## `POST /memos` の仕様を読む

OpenAPIはHTTPで呼び出すAPIの仕様を、ツールでも読める形で記述するための規格です。第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)にある `@hono/zod-openapi` を使って、仕様書を取得してみましょう。

```sh
pnpm exec hono request /openapi.json src/openapi.ts
```

表示された `data.body` の中で `paths`、`/memos`、`post` の順に開きます。何を送るかは `requestBody` に、何が返るかは `responses` に書かれています。

まず、`requestBody` の中の `content`、`application/json`、`schema` とたどってください。

```json
{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 1, "maxLength": 100 }
  },
  "required": ["title"]
}
```

ここから、タイトルは必須の文字列で、長さに上限と下限があることが分かります。

次に `responses` の `201` と `400` で、それぞれ `content` を開きます。成功時に必要な項目は `id`、`title`、`createdAt` で、入力エラー時は `error.code` です。第18章でTypeScriptの型から読み取った情報の一部を、ほかの言語を使う人にも渡せます。

## 入力と応答の定義

`src/openapi.ts` の前半を見てください。このファイルではOpenAPIの情報を扱える `z` を `@hono/zod-openapi` から読み込みます。

```ts
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'

import { onError } from './errors.ts'

const input = z.object({ title: z.string().trim().min(1).max(100) })
const memo = input.extend({ id: z.string(), createdAt: z.string() })
const invalid = z.object({ error: z.object({ code: z.string() }) })
const route = createRoute({
  method: 'post',
  path: '/memos',
  request: {
    body: { required: true, content: { 'application/json': { schema: input } } },
  },
  responses: {
    201: { description: '作成', content: { 'application/json': { schema: memo } } },
    400: { description: '入力エラー', content: { 'application/json': { schema: invalid } } },
  },
})
```

`input` は送信するタイトルの条件です。`memo` はそこに作成後のIDと日時を加えたもので、`invalid` は入力エラーの形式です。定義を分けると、送信時にはIDが要らないことや、エラー時にタイトルが返らないことも分かります。

ここで、本文が必須という指定と、タイトルが必須という指定を区別してください。`body` の `required: true` はリクエストに本文を要求します。JSONの中で `title` が必須なのは、`input` で省略できない項目として定義しているためです。

## 実際の応答を作る

ファイルの後半です。`app.openapi()` にルート、成功時の処理、検証結果を受け取る関数を順に渡します。

```ts
const app = new OpenAPIHono()
app.onError(onError)
app.openapi(route, (c) => {
  const { title } = c.req.valid('json')
  return c.json({
    id: crypto.randomUUID(), title, createdAt: new Date().toISOString(),
  }, 201)
}, (result, c) => {
  if (!result.success) return c.json({ error: { code: 'INVALID_TITLE' } }, 400)
})
app.doc('/openapi.json', {
  openapi: '3.0.3',
  info: { title: 'Memo API', version: '1.0.0' },
})

export default app
```

検証に成功すると `c.req.valid('json')` から検証後の値を受け取れます。タイトルが条件に合わないときは、最後の関数が `INVALID_TITLE` を返します。JSONとして読み取れないときは、項目の検証より前に例外が発生するため、第7章の `onError` で `BAD_REQUEST` を返します。

`app.doc()` の `3.0.3` は仕様書が準拠するOpenAPIのバージョンです。`1.0.0` はメモAPIのバージョンで、Honoを更新するたびに変える必要はありません。

この例は入力と出力に注目するため、作成結果を返すところで終えています。保存や認証の処理を追加したら、重複時の409や認証失敗時の401も仕様に加えます。

## 空白だけのタイトルを送ってみる

仕様書の `minLength: 1` だけを読むと、空白1文字でも条件を満たすように見えます。実際の応答と照らし合わせてみましょう。

| 送信する本文 | ステータス | 観察する場所 |
| --- | --- | --- |
| `{"title":" 買い物 "}` | 201 | 応答の `title` から前後の空白が取り除かれる |
| `{"title":" "}` | 400 | `error.code` が `INVALID_TITLE` |
| `{` | 400 | `error.code` が `BAD_REQUEST` |

```sh
pnpm exec hono request /memos src/openapi.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":" "}'
pnpm exec vitest run test/contract.test.ts
```

空白1つは長さ1の文字列ですが、サーバーは `trim()` で空白を取り除いた後に長さを調べます。この順序は生成した仕様書からは読み取れません。スマートフォンの入力欄でも同じ検証をするには、空白を取り除くタイミングを仕様書に書き添える必要があります。

### 練習　説明と入力例を追加する

`input` の定義を次のように置き換えて、もう一度 `/openapi.json` を取得してください。`title` の中に `description` と `example` が加わります。

```ts
const input = z.object({
  title: z.string().trim().min(1).max(100).openapi({
    description: '前後の空白を除いた長さが1〜100のタイトル。空白だけは不可。',
    example: '買い物',
  }),
})
```

仕様書を書き換えても、テストの3つの入力に対する処理は変わりません。`test/contract.test.ts` では、文書の検査と動作の検査を分けています。

```ts
it('仕様書に作成成功と入力エラーの両方を載せる', async () => {
  const doc = await (await app.request('/openapi.json')).json()
  for (const code of ['201', '400']) {
    expect(doc).toHaveProperty([
      'paths', '/memos', 'post', 'responses', code, 'content', 'application/json',
    ])
  }
})
```

このテストで調べるのは、仕様書の201と400の両方にJSONの定義があるかどうかです。別のテストでは実際にPOSTし、成功時の3項目と失敗時のエラーコードを確認します。

仕様書に400の定義がなければ、文書のテストが失敗します。入力が不正なのに400が返らなければ、POSTのテストが失敗します。

## 公開後の互換性

たとえば `title` を `name` に改名したいとします。すでに配布したスマートフォンアプリは、更新されるまで `title` を送り続けます。サーバーだけを先に切り替えると、それまで作れていたメモがすべて400になります。

変更前のクライアントが送るリクエストを保存し、新しいサーバーで受け付けられるかを試します。次は反対に、新しいサーバーが返す応答を以前のクライアントで読めるか調べます。

| 予定している変更 | 先に調べること |
| --- | --- |
| 作成時に `category` を必須にする | 今の利用者が送るJSONにはその項目があるか |
| 成功時の `createdAt` を省く | 既存の一覧画面が日時を表示していないか |
| エラーの `code` を変える | 再入力を促す画面がその値で分岐していないか |
| 応答に任意の項目を加える | 未知の項目を拒むクライアントがあるか |

旧形式を受け付けながら移行できる場合は、移行先と期限を伝え、古い形式の利用状況を確認します。両立が難しい場合は、期間を決めて `/v1` と `/v2` の両方を提供する方法もあります。

### 練習　RPCとOpenAPIの使い分け

同じチームで管理するTypeScriptの画面が1つあり、さらに別チームが外部連携を担当します。どの情報をどちらへ渡しますか。

:::details 解答

画面の開発には第18章のクライアントが便利です。コードを書きながらパスや応答の型を確認できます。外部連携にはOpenAPI文書と実際に送れる入力例を渡せます。両方を使う場合は同じルートから情報を取り、検証後の変換や失敗時の振る舞いを例とテストで補います。本書の2つのファイルは比較のために分けてあります。

:::

[Zod OpenAPIのルート定義とドキュメント生成](https://github.com/honojs/middleware/tree/main/packages/zod-openapi)
