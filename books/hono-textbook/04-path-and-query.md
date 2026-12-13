---
title: "URLから検索条件を読み取る"
---

検索欄に何も入力せずに送信したとき、ブラウザが開くURLは画面の作りによって `/memos` にも `/memos?q=` にもなります。入力欄の見た目は同じでも、Honoが受け取る値は違います。

## 検索語の省略と空文字

`src/requests.ts` の一覧用ルートは、受け取った検索条件をそのまま返します。

```ts
app.get('/memos', (c) => {
  const { q } = c.req.query()
  const tags = c.req.queries('tag')
  return c.json({ q, tags })
})
```

検索語 `q` の指定だけを変えて、3つのURLを試してみましょう。

```sh
pnpm exec hono request /memos src/requests.ts
pnpm exec hono request '/memos?q=' src/requests.ts
pnpm exec hono request '/memos?q=hono' src/requests.ts
```

| リクエスト | `q` の値 | JSONの本文 |
| --- | --- | --- |
| `/memos` | `undefined` | `{}` |
| `/memos?q=` | 空文字列 | `{"q":""}` |
| `/memos?q=hono` | `"hono"` | `{"q":"hono"}` |

`q` を省くと `c.req.query('q')` は `undefined` を返します。オブジェクトをJSONにするとき、値が `undefined` のプロパティは省かれるため、`c.json({ q: undefined })` の本文は `{}` です。

第2章の `c.json(undefined)` は値全体をJSONにできないので例外になります。

一方、`?q=` を付けると `q` は空文字列になり、JSONにも残ります。2つの入力を同じ意味にするかはAPIの設計次第です。第13章では検索欄を消したときに一覧全体に戻れるよう、どちらも「絞り込みなし」とします。

## パスとクエリの使い分け

`/memos/42` の `42` はパスの一部で、特定のメモを指します。これに対して `/memos?q=hono` の `q=hono` はクエリです。メモの一覧から条件に合うものを探すときに使います。

## `c.req` とWeb標準の `Request`

Honoはリクエストの情報を読み取りやすいように、`HonoRequest` というオブジェクトを `c.req` に用意します。メソッドは `c.req.method`、完全なURLは `c.req.url`、パスは `c.req.path` で取得できます。

別のライブラリに元の `Request` を渡したいときは `c.req.raw` を使います。

## リクエストから値を読む

### パスパラメーターを読む `c.req.param()`

`c.req.param('id')` のように名前を指定すると、値を文字列で受け取れます。`:id?` のように省略できるパラメーターの型は `string | undefined` です。引数を省くと、ルートに定義したパスパラメーターをまとめてオブジェクトで取得できます。

```ts
app.get('/users/:userId/memos/:memoId', (c) => {
  const userId = c.req.param('userId')
  const allParams = c.req.param() // { userId: string, memoId: string }
  return c.json({ userId, allParams })
})
```

### クエリを1つずつ読む場合とまとめて読む場合

`GET /memos?q=hono&tag=ts&tag=v5` には `tag` が2回出てきます。最初の値だけが必要なら `c.req.query()`、同じキーの値をすべて配列で受け取りたいなら `c.req.queries()` を使います。

次の比較用ルートを試すときは、冒頭の `/memos` を残したまま `src/requests.ts` の `export default app` の前に追加してください。

```ts
app.get('/query-example', (c) => {
  const q = c.req.query('q')          // 'hono' | undefined
  const tags = c.req.queries('tag')   // ['ts', 'v5'] | undefined
  const all = c.req.query()           // v5: Record<string, string | undefined>
  const allMulti = c.req.queries()    // v5: Record<string, string[] | undefined>
  return c.json({ q, tags, all, allMulti })
})
```

引数なしで `c.req.query()` や `c.req.queries()` を呼び出すと、指定されていないキーの値は `undefined` です。v5ではこの可能性が戻り値の型にも反映されます。たとえば `page` を省いたときに1ページ目を表示するなら、`const page = all.page ?? '1'` と書けます。

### HTTPヘッダーを読む `c.req.header()`

ヘッダー名は大文字と小文字を区別しません。`c.req.header('Authorization')` と `c.req.header('authorization')` で同じ値を取得できます。引数なしで全ヘッダーを取得すると、オブジェクトのキーはすべて小文字になります。

```ts
app.get('/inspect', (c) => {
  const auth = c.req.header('Authorization')   // string | undefined
  const allHeaders = c.req.header()            // キーはすべて小文字
  const ua = allHeaders['user-agent']
  return c.json({ hasAuth: Boolean(auth), ua })
})
```

ヘッダーには認証情報も含まれるので、この例では値があるかどうかだけを返しています。

## 同じキーで複数のタグを送る

冒頭の `/memos` にタグを2つ送ってみましょう。シェルが `&` を特別な記号として解釈しないよう、URL全体を引用符で囲みます。

```sh
pnpm exec hono request '/memos?q=hono&tag=ts&tag=v5' src/requests.ts
```

```json
{"q":"hono","tags":["ts","v5"]}
```

比較用の `/query-example` も追加した方は、上のコマンドの `/memos` だけを `/query-example` に替えてください。`all.tag` には最初の `"ts"`、`allMulti.tag` には `["ts","v5"]` が入ります。

`queries('tag')` は複数選んだタグを受け取った順に返します。ただし `?tag=ts,v5` と送ると、`ts,v5` という文字列が1つだけ配列に入ります。カンマで区切るか、同じキーを繰り返すかはAPIの仕様として決めておきます。

### 数字を含むクエリ

`?limit=10` を送ったとき、`c.req.query('limit')` は文字列の `"10"` です。そのまま `1` を足すと `"101"` になります。省略された場合にだけ既定値を入れたいなら、次のように書けます。

```ts
const raw = c.req.query('limit') ?? '10'
const limit = Number(raw)
if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
  return c.json({ error: { code: 'INVALID_LIMIT' } }, 400)
}
```

このコードはハンドラーの一部です。`?limit=` のように空文字を渡した場合は `Number('')` が実行され、結果は0になります。空文字も未指定として扱うなら、数値に変える前に判定します。第13章ではこの判定をスキーマにまとめます。

## 練習　`??` と `||` の違い

冒頭の3つのURLのうち、`q ?? '全件'` と `q || '全件'` で結果が変わるのはどれでしょうか。

:::details 解答

差が出るのは `/memos?q=` です。`??` は `null` または `undefined` のときだけ右辺を使うので、左辺の空文字列が残ります。`||` では空文字列も偽として扱うため、結果は `'全件'` になります。

:::

[HonoRequestの引数と戻り値](https://hono.dev/docs/api/request)
