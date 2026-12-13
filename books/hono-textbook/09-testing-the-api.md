---
title: "実習　削除したメモはもう読めないか"
---

削除ボタンを押すとメモが消えたのに、ページを開き直すとまた表示される。こうした不具合を画面を作る前に見つけられるように、APIのテストを書きます。

使うアプリは `src/crud.ts` です。この章から始める方は、第1章で紹介した[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)で依存関係をインストールしてください。データベースの準備は要りません。

## 1件のメモを6回のリクエストで追う

最初のリクエストでメモを作り、応答からIDを取り出します。残りの5回はすべてそのIDを使います。

```mermaid
sequenceDiagram
  participant T as テスト
  participant A as Hono
  T->>A: POST /memos （買い物）
  A-->>T: 201 と id
  T->>A: GET /memos/{id}
  A-->>T: 200 買い物
  T->>A: PATCH /memos/{id} （牛乳）
  A-->>T: 200
  T->>A: GET /memos/{id}
  A-->>T: 200 牛乳
  T->>A: DELETE /memos/{id}
  A-->>T: 204
  T->>A: GET /memos/{id}
  A-->>T: 404 MEMO_NOT_FOUND
```

`createApp()` を呼ぶのは図の最初の1回だけです。途中で呼び直すと、保存先が空の `Map` に変わります。そこに同じIDを指定して404が返っても、最初のアプリからメモが消えたかどうかは分かりません。

## 1. メモの作成をテストする

最初の1回だけ、`practice/09-start.ts` を `test/practice.test.ts` にコピーします。`-n` は同名のファイルを上書きしないための指定です。

```sh
cp -n practice/09-start.ts test/practice.test.ts
pnpm exec vitest run test/practice.test.ts
```

2回目からはテストを実行する行だけを使ってください。ファイル名を指定すれば、自分の実習だけを実行できます。`pnpm test` では `test` ディレクトリの `*.test.ts` がすべて対象になります。

コピーしたファイルには、メモを作成して201が返ることを確認するテストが入っています。

```ts:test/practice.test.ts
import { expect, it } from 'vitest'
import { createApp } from '../src/crud.ts'

function json(method: string, body: unknown) {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

it('削除したメモをもう一度読む', async () => {
  const app = createApp()
  const created = await app.request('/memos', json('POST', { title: '買い物' }))
  expect(created.status).toBe(201)
  const { id } = await created.json() as { id: string }
  const path = '/memos/' + id
  // ここに更新、読み直し、削除、再取得の検証を追加する
})
```

`it()` の第1引数がテストの名前、第2引数がテストを実行する関数です。`expect(created.status).toBe(201)` で実際のステータスと期待値の201を比較しています。

試しに期待値を200に変えて実行し、Vitestがどんな違いを報告するか見てみましょう。確認が済んだら201に戻します。

### `app.request()` の引数

| 引数 | 今回の値 | 何を表すか |
| --- | --- | --- |
| 第1引数 | `'/memos'` | 送信先。`Request` 自体を渡すこともできる |
| 第2引数 | `json('POST', ...)` | メソッド、ヘッダー、本文など。省略するとパス指定ではGET |
| 第3引数 | 省略 | `c.env` に渡す値。第16章でデータベースとテスト用の鍵を渡す |
| 第4引数 | 省略 | Workersの実行コンテキスト。`waitUntil()` などを使うときに検討する |

このテストで定義した `json()` は送信するデータを文字列に変換し、形式を知らせるヘッダーと一緒に返します。名前は似ていますが、Honoの `c.json()` が作るのはアプリから返す応答です。

## 2. 更新したタイトルを別のリクエストで読む

実習ファイルのコメントの位置に、メモを取得してタイトルを比較する処理を追加してください。最初の `GET` で読みたいタイトルは「買い物」です。`PATCH` で「牛乳」に変更したら、もう一度 `GET` で同じメモを読み、タイトルが「牛乳」になっているか確かめます。

:::details 解答　更新前後のタイトルを比較する

```ts
const before = await app.request(path)
expect(await before.json()).toMatchObject({ id, title: '買い物' })

const edited = await app.request(path, json('PATCH', { title: '牛乳' }))
expect(edited.status).toBe(200)
const after = await app.request(path)
expect(await after.json()).toMatchObject({ id, title: '牛乳' })
```

`toMatchObject()` では、指定したプロパティを比較します。作成日時が毎回変わっても、同じIDのメモのタイトルがどう変わったかだけを調べられます。

:::

テストが成功したら、`src/crud.ts` の `store.set(id, updated)` を一時的にコメントアウトしてもう一度実行します。更新の応答は200でも、次の取得で「買い物」が返るため、今度はテストが失敗します。失敗した行を確かめてから保存処理を戻してください。

## 3. 削除したIDをもう一度読む

`DELETE` が成功したときは本文が空であることを確認します。さらに同じIDに `GET` を送り、第7章で扱った2種類の404のうち、メモが見つからない場合の404が返ることを確かめてください。

:::details 解答　404の本文まで比較する

```ts
  const removed = await app.request(path, { method: 'DELETE' })
  expect(removed.status).toBe(204)
  expect(await removed.text()).toBe('')
  const missing = await app.request(path)
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: { code: 'MEMO_NOT_FOUND' } })
```

`toEqual()` でオブジェクト全体を比較します。URLの書き間違いなら `ROUTE_NOT_FOUND` になるため、期待と違う理由での404を見逃しません。

:::

### テストの実行と失敗の原因

```sh
pnpm exec vitest run test/practice.test.ts
```

Vitestが表示するテストの件数は1件です。この中で、冒頭の図にある6回のリクエストを順に送っています。失敗したときはVitestが最初に指摘した箇所を調べます。

| 実際の結果 | 考えられる原因 |
| --- | --- |
| 作成で400 | `json()` の本文の形か、`Content-Type` が違う |
| 作成後のGETで404 | 作成時と違うアプリに送った、またはIDを取り違えた |
| 更新の後も「買い物」と読める | 変更後のオブジェクトを保存していない |
| 削除後に `SyntaxError` | 204の本文を `json()` で読んでいる |
| 削除後に `ROUTE_NOT_FOUND` | 消えたメモを読んだつもりで、登録されていないURLを呼んでいる |

`expect` で比較に失敗すると、後ろの検査は実行されません。今回は前の操作で保存したメモを次の操作で使うので、作成から削除までを1つにまとめました。不正な入力のように、この一連の操作に依存しない検査は別のテストに分けます。

## 4. 不正な入力が保存されていないことを確かめる

不正な入力に対して400が返っても、メモが保存されていたら困ります。`test/crud.test.ts` ではエラーの応答を調べた後で一覧を取得し、メモが増えていないことも確かめています。

```ts
it('構文と値の誤りを見分け、失敗したメモは残さない', async () => {
  const app = createApp()
  for (const title of ['  ', 123, 'あ'.repeat(101)]) {
    const bad = await app.request('/memos', json('POST', { title }))
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: { code: 'INVALID_TITLE' } })
  }
  const broken = await app.request('/memos', { ...json('POST', {}), body: '{"title":' })
  expect(broken.status).toBe(400)
  expect(await broken.json()).toEqual({ error: { code: 'BAD_REQUEST' } })
  expect(await (await app.request('/memos')).json()).toEqual({ items: [] })
})
```

`body` に意図的に不完全な文字列を渡しています。`JSON.stringify()` を通すと、文字列として正しいJSONになってしまうので、ここだけ値を上書きします。

## `testClient()` でルートを呼び出す

`app.request()` はURLを文字列で書けるので、未定義のパスや壊れたJSONを試すときに便利です。一方、アプリの型に従ってリクエストを組み立てたいときは `hono/testing` の `testClient()` が使えます。

```ts
it('testClientで作成と詳細取得をつなぐ', async () => {
  const client = testClient(createApp())
  const res = await client.memos.$post({ json: { title: '牛乳' } })
  if (res.status !== 201) throw new Error('作成に失敗')
  const { id } = await res.json()
  const found = await client.memos[':id'].$get({ param: { id } })
  expect(found.status).toBe(200)
  expect(await found.json()).toMatchObject({ id, title: '牛乳' })
})
```

作成時の `res.status` が201なら本文は作成したメモ、400なら入力エラーです。`expect` に期待値の201を書くだけでは、TypeScriptがその後のコードで応答の型を絞り込めるとは限りません。そこで、失敗した場合の処理を分岐の中で終えています。分岐の後に残るのは作成に成功した場合だけなので、`id` を読み取れます。

`pnpm exec vitest run test/crud.test.ts` で解答の3件だけを実行できます。これで作成から削除後の再取得まで、毎回同じ条件で確かめられます。次はアプリを複数のファイルに分けても `client.memos` の補完を使えるようにします。

[Honoのテスト](https://hono.dev/docs/guides/testing)・[型を使ったテスト](https://hono.dev/docs/helpers/testing)
