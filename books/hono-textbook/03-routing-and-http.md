---
title: "どのルートが呼ばれるのか"
---

最新のメモを取得するために `GET /memos/recent` を送ったら、`{"id":"recent"}` が返ってきました。なぜ `recent` がメモのIDとして扱われたのでしょうか。

## ルートの登録順

次のコードを `src/order.ts` に保存し、`node src/order.ts` を実行します。

```ts:src/order.ts
import { Hono } from 'hono'

const app = new Hono()
app.get('/memos/:id', (c) => c.json({ id: c.req.param('id') }))
app.get('/memos/recent', (c) => c.json({ kind: 'recent' }))

const res = await app.request('/memos/recent')
console.log(await res.json())
```

`/memos/:id` の `:id` には `123` も `recent` も入ります。つまり、今回送った `/memos/recent` は両方のルートに一致します。

ここでは先に登録した `/memos/:id` のハンドラーが応答を返すので、後ろの `/memos/recent` は呼ばれません。`app.get()` の2行を入れ替えて、もう一度実行してみましょう。

| 先に登録したルート | ステータス | 応答の本文 |
| --- | --- | --- |
| `/memos/:id` | 200 | `{"id":"recent"}` |
| `/memos/recent` | 200 | `{"kind":"recent"}` |

どちらの順でもステータスは200です。**どのルートが応答を返したか**は、本文の `id` と `kind` で見分けられます。

固定のパスを先に登録した例は `pnpm exec hono request /memos/recent src/requests.ts` でも試せます。`test/examples.test.ts` にもこの例があるので、第9章で本文を比較するテストを書くときに参照してください。

## メソッドとパスの組み合わせ

一覧を読む `GET /memos` と、メモを作る `POST /memos` はパスが同じです。HonoはパスとHTTPメソッドの両方を見て、呼び出すハンドラーを選びます。

```mermaid
flowchart TD
  Req["HTTPリクエスト"] --> Router["ルーター"]
  Router --> M1{"メソッドとパスを照合"}
  M1 -->|"GET /memos"| H1["一覧を取得"]
  M1 -->|"GET /memos/:id"| H2["IDで1件を取得"]
  M1 -->|"POST /memos"| H3["メモを作成"]
  M1 -->|"一致なし"| NF["未登録のため404"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class Router,M1 primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class H1,H2,H3 support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class Req neutral
  classDef failure fill:#FEE2E2,stroke:#DC2626,color:#7F1D1D
  class NF failure
```

同じリクエストを繰り返したときの結果も、メソッドによって異なります。

| メソッド | Hono API | 安全性 | 冪等性 | 主な用途 |
|---|---|:---:|:---:|---|
| `GET` | `app.get(path, handler)` | ○ | ○ | リソースの取得（一覧・詳細） |
| `POST` | `app.post(path, handler)` | × | × | メモの新規作成 |
| `PUT` | `app.put(path, handler)` | × | ○ | リソース全体の置き換え（または指定 ID での作成） |
| `PATCH` | `app.patch(path, handler)` | × | △ | リソースの一部フィールドだけを更新 |
| `DELETE` | `app.delete(path, handler)` | × | ○ | リソースの削除 |

表の「安全性」が○なら、呼び出し側はサーバーの状態を変更するよう求めていません。「冪等性」は同じ要求を何度送っても、サーバーの状態に与える影響が1回のときと同じかどうかを表します。

たとえば本書のメモAPIで、同じIDのメモを2回削除すると、1回目は204、2回目は404です。応答は違っても、メモが存在しないという結果は同じです。これが `DELETE` の冪等性です。

一方、`PATCH` の結果は処理の内容によります。タイトルを「牛乳」に変える処理なら、2回実行しても「牛乳」のままです。末尾に文字を追加する処理なら2回分の文字が増えます。表の△はこの違いを表します。

### app.all() と app.on()

複数のメソッドやパスで同じハンドラーを使うときは、`app.on()` にそれぞれ配列を渡せます。

```ts
// 特定メソッドの組み合わせを登録
app.on(['GET', 'POST'], '/check', (c) => c.json({ status: 'ok' }))

// 複数パスへ同じ Handler を登録
app.on('GET', ['/v1/ping', '/v2/ping'], (c) => c.text('pong'))

// すべての HTTP メソッドに一致
app.all('/debug/*', (c) => c.text(`Method: ${c.req.method}`))
```

`app.all()` はすべてのメソッドに一致します。先頭に登録してそこで応答を返すと、後ろの個別のルートは呼ばれません。どのルートにも一致しないときだけエラーを返すには、第7章の `app.notFound()` が使えます。

## パスパラメーターと正規表現

冒頭の `:id` のように、パスの一部を値として受け取る仕組みを**パスパラメーター**といいます。ハンドラーでは `c.req.param('id')` で値を読みます。次の4つはそれぞれ独立した例です。

```ts
// 単一パラメーター
app.get('/memos/:id', (c) => {
  const id = c.req.param('id') // string
  return c.json({ id })
})

// 複数パラメーター（引数なしで全件オブジェクトを取得可能）
app.get('/users/:userId/memos/:memoId', (c) => {
  const { userId, memoId } = c.req.param()
  return c.json({ userId, memoId })
})

// 任意パラメーター（末尾に ? を付けると省略時も一致する）
app.get('/archive/:year?', (c) => {
  const year = c.req.param('year') ?? 'latest' // 省略時には latest
  return c.json({ year })
})

// 正規表現による制約（:name{pattern}）
app.get('/items/:code{[A-Z0-9]{4}}', (c) => {
  return c.json({ code: c.req.param('code') })
})
```

最後の例は英大文字と数字からなる4文字のコードだけを受け付けます。`/items/AB12` は一致しますが、`/items/abc` は一致しません。ほかに該当するルートがなければ404になります。

入力した人に「コードは英大文字と数字で4文字にしてください」と伝えたい場合は、ルートでは文字の種類や長さを制限せず、第6章の方法で値を検証します。

## v5のワイルドカード

静的ファイルの配信やフォールバックには、`*` を使ったルートが便利です。v4ではルーターの実装によって一致するパスが異なる場合がありました。v5ではどのルーターでも、`*` を書く位置によって次のように決まります。

| ルートパターン | テストするパス | v5 での一致 | ルールのポイント |
|---|---|:---:|---|
| `/files/*` | `/files/a/b.txt` | 一致 | 以降のサブパス全体を受け取る |
| `/x*/y` | `/x/y`、`/xz/y` | 一致 | セグメント末尾の `*` は0文字以上に一致する |
| `/x*y` | `/xay` | 不一致 | セグメント途中の `*` はワイルドカードとして解釈されない |
| `/wild/*/card` | `/wild//card` | 不一致 | 単独セグメント `*` は空でない1セグメントにのみ一致 |
| `/files/*/:name?` | — | 非サポート | ワイルドカード直後の任意パラメーターは v5 で廃止 |

## strictモードと末尾スラッシュ

`new Hono()` の初期設定は `{ strict: true }` です。末尾にスラッシュがある `/memos/` と、スラッシュのない `/memos` を区別します。

```ts
// strict: false にすると /memos と /memos/ を同一視する
const looseApp = new Hono({ strict: false })
```

## 練習　`/health/` でも200を返す

`src/requests.ts` に `/health/` と `/health` を送ってみてください。どちらにも同じ応答を返すには、アプリのどの設定を変えればよいでしょうか。

:::details 解答

初期設定で `/health/` に返るのは404です。`new Hono({ strict: false })` に変えるとどちらも200になります。

この設定はアプリ全体に適用されます。特定の古いURLだけを新しいURLに案内したい場合は、そのURLに `c.redirect()` を返すルートを用意する方法もあります。確認したら `new Hono()` に戻してください。

:::

[ルートの登録順とパスの書き方](https://hono.dev/docs/api/routing)・[v5の一致規則](https://hono.dev/docs/guides/migrating-to-v5)
