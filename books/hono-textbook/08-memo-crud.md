---
title: "メモを作成・取得・更新・削除する"
---

メモのタイトルを「買い物」から「牛乳」に変えたとします。更新の応答に「牛乳」と表示されても、一覧を開き直すと「買い物」のままかもしれません。

`src/crud.ts` で1件のメモを作り、タイトルを変更してから削除するまで、保存した内容と応答を比べてみましょう。

## メモを操作する5つのルート

作成（Create）、読み取り（Read）、更新（Update）、削除（Delete）の頭文字を取って、これらの操作をCRUDと呼びます。読み取りは一覧と詳細に分け、合計5つのルートを用意します。

| 操作 | メソッドとパス | 成功ステータス | レスポンス例 |
|---|---|---|---|
| 一覧取得 | `GET /memos` | `200 OK` | `{ items: [...] }` |
| 詳細取得 | `GET /memos/:id` | `200 OK` | `{ id, title, createdAt }` |
| 新規作成 | `POST /memos` | `201 Created` | `{ id, title, createdAt }` |
| 部分更新 | `PATCH /memos/:id` | `200 OK` | `{ id, title, createdAt }` |
| 削除 | `DELETE /memos/:id` | `204 No Content` | ボディなし |

詳細取得、部分更新、削除の対象が見つからない場合は、いずれも404と `MEMO_NOT_FOUND` を返します。一覧はメモが1件もなくても200です。

利用者がメモの作成時に送るのはタイトルだけです。サーバーがIDと作成日時を決めます。タイトルを変更してもIDは変わらないので、URLを共有した人は同じリンクから編集後のメモを読めます。

クライアントから扱いやすいように、JSONのフィールド名は `createdAt` のような `camelCase` にそろえます。日時には `new Date().toISOString()` で作ったタイムゾーン付きのISO 8601文字列を使います。

## アプリごとに `Map` を用意する

まずはデータベースを用意せず、JavaScriptの `Map` にメモを保存します。次の抜粋は `src/crud.ts` の冒頭です。以降は同じ関数の続きを読みます。

```ts
import { Hono } from 'hono'
import { onError } from './errors.ts'
import { validateTitle } from './validation.ts'

type Memo = { id: string; title: string; createdAt: string }
const missing = { error: { code: 'MEMO_NOT_FOUND' } }

export function createApp() {
  const store = new Map<string, Memo>()
  const app = new Hono()
  app.onError(onError)
  app.notFound((c) => c.json({ error: { code: 'ROUTE_NOT_FOUND' } }, 404))
```

`Map` のキーはID、値はメモ全体です。`createApp()` を呼ぶたびに新しい `Map` ができ、同じアプリのハンドラーはすべてその `store` を参照します。

`app.get()` に渡した関数の中で `Map` を作ると、リクエストのたびに空に戻ります。逆にモジュール全体で1つの `Map` を共有すると、テストごとにアプリを作り直しても前のテストのメモが残ります。第9章ではこの違いを利用し、テストごとに空の状態から始めます。

## 作成したメモを一覧で読む

コードでは一覧の `.get()`、作成の `.post()` の順にメソッドをつないでいます。ルートを登録した順に関係なく、利用者はどちらからでも呼び出せます。

```ts
  return app
    .get('/memos', (c) => c.json({ items: [...store.values()] }))
    .post('/memos', validateTitle, (c) => {
      const { title } = c.req.valid('json')
      const memo = {
        id: crypto.randomUUID(),
        title,
        createdAt: new Date().toISOString(),
      }
      store.set(memo.id, memo)
      return c.json(memo, 201)
    })
```

作成前に一覧を取得すると `{"items":[]}` が返ります。ここで `POST /memos` にタイトルを送ると、第6章の `validateTitle` が入力を検証し、ハンドラーが `store.set()` でメモを保存します。201の応答に含まれるIDは次のリクエストで使えます。

もう一度一覧を取得すると、今度は `items` にメモが1件入っています。`store.values()` が返すイテレーターを `[...store.values()]` で配列にしたものです。こうして配列に `items` という名前を付けておけば、後で応答に次のページの情報を追加しても、同じ方法で一覧を取り出せます。

## IDを指定してタイトルを更新する

詳細取得と更新は、まずメモを探すところまでが共通です。

```ts
    .get('/memos/:id', (c) => {
      const memo = store.get(c.req.param('id'))
      if (!memo) return c.json(missing, 404)
      return c.json(memo, 200)
    })
    .patch('/memos/:id', validateTitle, (c) => {
      const id = c.req.param('id')
      const memo = store.get(id)
      if (!memo) return c.json(missing, 404)
      const updated = { ...memo, title: c.req.valid('json').title }
      store.set(id, updated)
      return c.json(updated, 200)
    })
```

更新時に `{ ...memo, title: ... }` と書くと、元の `id` と `createdAt` を保ったまま、タイトルだけが新しい値になります。`updated` を作っただけでは `Map` の中身は変わらないので、同じキーで `store.set()` を呼びます。

試しに `store.set()` の行を消したとします。それでも `PATCH` の応答には `updated` の新しいタイトルが表示されます。**変更が保存されたかどうか**を確かめるには、同じIDを指定して、もう一度 `GET` でメモを読み出す必要があります。

## メモの削除と204の応答

`Map.delete()` はキーが存在して削除できた場合に `true` を返します。削除する前に別の読み取りを行う必要はありません。

```ts
    .delete('/memos/:id', (c) => {
      if (!store.delete(c.req.param('id'))) return c.json(missing, 404)
      return c.body(null, 204)
    })
}

export default createApp()
```

204には本文がないので、受け取った側で `res.json()` を呼ぶと読み取りに失敗します。成功を知りたい場合は `res.status` を見ます。

## 作成から削除までを実行する

`src/try.ts` を作り、次のコードを `node src/try.ts` で動かします。ブラウザの `fetch()` と同じように、`app.request()` の第2引数でメソッド、ヘッダー、本文を指定します。

```ts:src/try.ts
import { createApp } from './crud.ts'

const app = createApp()
const created = await app.request('/memos', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: '買い物' }),
})
const { id } = await created.json() as { id: string }
const path = '/memos/' + id
console.log(created.status)
console.log((await app.request(path)).status)
console.log((await app.request(path, { method: 'DELETE' })).status)
console.log((await app.request(path)).status)
```

`201` で作成したメモを取得すると `200`、削除すると `204`、同じIDでもう一度取得すると `404` が表示されます。

ここでは短い確認用プログラムなので、応答を読み取る部分を `as` で簡略化しています。実行時にも応答の形式を確かめるには、第6章のようにスキーマを使えます。

CLIで同じことを試す場合は `pnpm exec hono batch flow.jsonl src/crud.ts` を使います。`hono request` を別々に起動すると、新しいプロセスに空の `Map` が作られ、直前に作成したメモを読み出せません。

### 削除する前にタイトルを更新する

先ほどは取得したメモをすぐに削除しました。今度は `src/try.ts` の `DELETE` を呼んでいる行の直前に、次の処理を挟みます。`path` と `app` は上のコードで作ったものです。

```ts
const renamed = await app.request(path, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: '牛乳' }),
})
console.log(renamed.status)
const list = await app.request('/memos')
console.log(await list.json())
```

実行し直すと、削除の前に200と `items` の配列が表示されます。メモは1件で、タイトルは「牛乳」です。末尾に `console.log(await (await app.request('/memos')).json())` も加えると、削除後は空の配列になります。

| 作業直後 | `Map` の中にあるもの | 一覧の件数 |
| --- | --- | ---: |
| 作成前 | 空 | 0 |
| 「買い物」を作成 | 発行したID → 買い物 | 1 |
| 「牛乳」に更新 | 同じID → 牛乳 | 1 |
| 削除 | 空 | 0 |

もし `PATCH` でもう一度IDを発行すると、「買い物」が残り、「牛乳」と合わせて2件になってしまいます。同じIDを使うと、元のURLでアクセスできるうえ、保存先でも同じ1件を書き換えられます。

画面を作る前でも、ここまでの操作は手元で繰り返せます。第9章では目で確認していた結果を `expect` で比較し、どの操作で予想と違う結果になったかを自動で調べます。

## 練習　削除をもう一度試す

最後の行の後でもう一度同じIDを削除したら、最初の削除と同じ結果になるでしょうか。

:::details 解答

2回目の `store.delete(id)` は `false` です。`MEMO_NOT_FOUND` の404になり、一覧は空のままです。削除済みでも204にする設計もあります。本書では、指定したメモが見つかったかどうかを呼び出し側で判断できるように404を返します。

:::

[Honoのルート登録とリクエスト](https://hono.dev/docs/api/hono)
