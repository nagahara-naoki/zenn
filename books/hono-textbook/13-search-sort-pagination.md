---
title: "検索結果を並べてページに分ける"
---

メモが3件あり、1ページに2件ずつ表示します。1ページ目に2件出たのに、2ページ目が空になりました。残りの1件はどこにいったのでしょうか。

第12章の準備ができていれば、`pnpm workers -t '同じ3件'` で正しくページを分けられる例を試せます。`workers/memos.test.ts` の2つ目のテストです。

## 3件を同じ時刻に保存する

同じ利用者が同じ時刻に保存した3件のメモで考えます。例ではIDを `3`、`2`、`1` とします。

| id | title | created_at |
| --- | --- | --- |
| 3 | メモ3 | 2026-12-01T00:00:00.000Z |
| 2 | メモ2 | 2026-12-01T00:00:00.000Z |
| 1 | メモ1 | 2026-12-01T00:00:00.000Z |

`ORDER BY created_at DESC` は作成日時が新しい順に並べる指定です。ところが、この3件はすべて同じ日時なので、日時だけでは順序が決まりません。そこで、日時が同じなら `id` の降順に並べます。

```sql
SELECT id, title, created_at
FROM memos
WHERE owner_id = ?
ORDER BY created_at DESC, id DESC
LIMIT 2;
```

1ページ目に表示するのはIDが3と2のメモです。2ページ目を取得するには「IDが2のメモより後」という条件をSQLで表す必要があります。

## 2ページ目の開始位置

まず、1ページ目の最後のメモから日時だけを取り出し、次のリクエストに渡してみます。`WHERE` は条件に合う行だけを選ぶ句です。

```sql
SELECT id, title, created_at
FROM memos
WHERE owner_id = ? AND created_at < ?
ORDER BY created_at DESC, id DESC
LIMIT 2;
```

IDが1のメモの作成日時は、IDが2のメモと同じです。指定した日時より前の行を探しても見つかりません。かといって `<=` にすると、すでに表示した3と2も含まれてしまいます。

次の読み取り位置を示す値を**カーソル**といいます。今回は日時とIDで並べたので、最後に表示したメモの日時とIDを組にして渡します。

```sql
SELECT id, title, created_at
FROM memos
WHERE owner_id = ?
  AND (created_at, id) < (?, ?)
ORDER BY created_at DESC, id DESC
LIMIT 2;
```

左の日時を先に比較し、等しければ右のIDを比較します。これで2ページ目にはIDが1のメモだけが残ります。

| 前ページの末尾から渡すもの | 1ページ目 | 2ページ目 |
| --- | --- | --- |
| 日時だけ、`<` で比較 | 3、2 | 0件 |
| 日時とID、組を `<` で比較 | 3、2 | 1 |

この例は日時もIDも降順です。IDだけ昇順に変えると、同じ日時ではIDが大きい行ほど後に来るので、比較条件も変わります。なお、`id` は `TEXT` 型です。数字に見えても文字列として並びます。

## 検索語と表示件数の指定

`workers/app.ts` の一覧ルートでは次のスキーマでクエリを検証します。第4章の `q` に加え、表示件数とページの開始位置を読みます。

```ts
const listQuery = z.object({
  q: z.string().trim().max(50).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  createdAt: z.iso.datetime().optional(),
  id: z.string().min(1).optional(),
}).refine(({ createdAt, id }) => Boolean(createdAt) === Boolean(id))
```

| クエリ | 結果 |
| --- | --- |
| 指定なし | 検索語は空、表示は最大10件 |
| `?q=メモ&limit=2` | 「メモ」を含むものを最大2件 |
| `?limit=0` | 範囲外で400 |
| `?id=2` | 日時がないので400 |
| `?createdAt=2026-12-01T00:00:00.000Z&id=2` | 指定した位置の次から読む |

`z.coerce.number()` は数字の文字列を数値に変換します。`.int().min(1).max(50)` がなければ、小数や極端に大きな数も通ってしまいます。ここでは1回の応答を50件までとしました。

末尾の `refine()` が受け付けるのは、日時とIDを両方指定した場合と、両方省いた場合だけです。片方しかないときに先頭ページを返すこともできますが、それでは同じページが何度も表示されたときに原因を探しにくくなります。そこで、この場合は400を返します。

### クエリからカーソルを作る

`workers/app.ts` で、クエリを受け取った直後の処理です。第12章で使った `d1Memos` の戻り値は `c.var.repo` から読み出せます。どの利用者のリポジトリを渡すかは、第14・15章で扱います。

```ts
  .get('/memos', zValidator('query', listQuery), async (c) => {
    const { q, limit, createdAt, id } = c.req.valid('query')
    const after = createdAt && id ? { createdAt, id } : undefined
    return c.json(await memoService(c.var.repo).page({ q, limit, after }))
  })
```

最初のリクエストには `createdAt` と `id` がないので、`after` は `undefined` です。2ページ目からは `{ createdAt, id }` を `after` としてサービスに渡します。

ページが変わっても、検索語 `q` と表示件数 `limit` は引き続き指定します。たとえば1ページ目で「読書」を検索したのに、2ページ目で `q` を省くと、検索対象がすべてのメモに広がってしまいます。

反対に、検索語を変えたときは古いカーソルを捨てて1ページ目から始めます。

## 利用者と検索語で絞り込む

次は `workers/repository.ts` の `list` です。`owner` はリポジトリを作るときに渡した利用者のIDです。

```ts
    async list({ q, limit, after }) {
      const cursor = after ? ' AND (created_at, id) < (?, ?)' : ''
      const params = after ? [after.createdAt, after.id] : []
      const result = await db.prepare(
        'SELECT ' + columns + ' FROM memos ' +
        'WHERE owner_id = ? AND instr(title, ?) > 0' + cursor +
        ' ORDER BY created_at DESC, id DESC LIMIT ?'
      ).bind(owner, q, ...params, limit).all<Memo>()
      return result.results
    },
```

SQLiteの `instr(title, ?)` は検索語が見つかった位置を返し、見つからなければ0を返します。検索語が空なら先頭で一致します。`%` や `_` もその文字自体を検索したいので、ここでは `LIKE` の代わりに `instr` を使います。

`cursor` に入るのはコードに書いた固定の条件か空文字列です。検索語やIDそのものは `bind()` に渡します。カーソルがなければプレースホルダーは3個、あれば5個です。SQLの `?` を先頭から数えながら、対応する値を確かめてください。

:::details 並び替えを利用者が選べるようにするには

`ORDER BY ?` に列名を渡しても、値として扱われます。受け付ける名前を決め、対応するSQLをアプリ側で選びます。次は選択肢を増やす場合の抜粋です。

```ts
const orders = {
  newest: 'created_at DESC, id DESC',
  title: 'title ASC, id ASC',
} as const
const sort = z.enum(['newest', 'title']).parse(value)
const orderBy = orders[sort]
```

`value` にはクエリから読み取った値を渡します。タイトル順ではカーソルも `title` と `id` に変えます。表示順や検索語を変更したら、古いカーソルを破棄して先頭から取得します。

:::

## 次のページの有無を調べる

表示件数を2件に指定して2件返ってきても、3件目があるかどうかは分かりません。そこで `src/service.ts` の `page` では表示件数より1件多く取得します。

```ts
    async page(filter: Filter) {
      const rows = await repo.list({ ...filter, limit: filter.limit + 1 })
      const items = rows.slice(0, filter.limit)
      const last = items.at(-1)
      const next = rows.length > filter.limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null
      return { items, next }
    },
```

3件取得できたら、最初の2件を表示します。カーソルに使うのは**最後に表示した2件目**です。3件目を使うと、次は4件目から始まるので3件目を読み飛ばしてしまいます。

2件以下なら続きはないので `next` は `null` です。冒頭のテストでは1ページ目の `next` を使って残りの1件を読み、2ページ目の `next` が `null` になることを確認しています。

```ts
it('作成日時が同じ3件を2件と1件に分ける', async () => {
  const repo = d1Memos(env.DB, 'demo')
  const createdAt = '2026-12-01T00:00:00.000Z'
  for (const id of ['1', '2', '3']) {
    await repo.insert({ id, title: 'メモ' + id, createdAt })
  }
  const service = memoService(repo)
  const first = await service.page({ limit: 2, q: 'メモ' })
  expect(first.items.map(m => m.id)).toEqual(['3', '2'])
  const second = await service.page({ limit: 2, q: 'メモ', after: first.next! })
  expect(second.items.map(m => m.id)).toEqual(['1'])
  expect(second.next).toBeNull()
})
```

### `next` から次のリクエストを作る

実際の画面では、サーバーから受け取った `next` を使えば、`items` の末尾を探し直さずに済みます。`workers/memos.test.ts` には、HTTPで2ページ目を取得するテストもあります。

```sh
pnpm workers -t 'HTTPで続き'
```

このテストには同じ日時の3件に加え、検索語を含まない4件目もあります。まず `GET /memos?q=メモ&limit=2` を送り、次の値を受け取ります。

```json
{ "createdAt": "2026-12-01T00:00:00.000Z", "id": "2" }
```

この値が `next` の中身です。`new URLSearchParams(page.next)` でクエリに変換し、1ページ目のURLに `&` を付けてつなぎます。

2ページ目に表示されるのは「メモ1」だけです。今度は `next` が `null` なので、これ以上リクエストを送る必要はありません。

このテストでは第14章の認証にテスト用のトークンを使います。SQLの並び順だけを確かめるなら、冒頭の `pnpm workers -t '同じ3件'` で十分です。

### ページ番号で取得する場合との違い

ページを番号で指定するか、最後に表示したメモの続きを取得するかは、画面の操作とデータ量に合わせて選びます。

| 方式 | パラメーター例 | メリット | デメリット | 向く画面 |
|---|---|---|---|---|
| Offset 方式 | `?page=3&limit=20` | 実装が単純。「3ページ目へ直接移動」ができる | 深いページほど `OFFSET` スキャンが重い。新着挿入で行がズレる | 管理画面・検索結果・中規模データ |
| Cursor 方式 | `?createdAt=...&id=2&limit=2` | 索引を使える条件では深いページにも移りやすい。新着が入っても重複・抜けが起きにくい | 任意のページ番号へ直接ジャンプできない | タイムライン・チャット・無限スクロール |

ページ番号を指定する場合は `LIMIT ? OFFSET ?` で先頭から飛ばす行数を決めます。たとえば3ページ目を1ページ20件で表示するなら、先頭の40件を飛ばします。取得の合間に行が増減すると位置がずれる点には注意が必要です。

本書は「続きを見る」を押すと次のメモを取得する画面を想定し、総件数を返しません。総件数も必要なら、一覧を取得するときと同じ利用者と検索語の条件で件数を調べます。全ページ分の件数を求めるときはカーソルによる絞り込みを外します。

## 練習　ちょうど2件で一覧が終わる場合

`workers/memos.test.ts` の「作成日時が同じ3件を2件と1件に分ける」テストを複製し、名前を「2件で一覧が終わる」に変えます。元のテストは残してください。複製した方で `['1', '2', '3']` を `['1', '2']` に減らします。最初のページの `next` はどうなるでしょうか。

:::details 解答

2件はどちらも表示され、余分な1件がないため `next` は `null` です。`const first = ...` の次からテストの最後の `})` の直前までを、次の2行に置き換えます。先頭のIDも変わります。

```ts
expect(first.items.map(m => m.id)).toEqual(['2', '1'])
expect(first.next).toBeNull()
```

`pnpm workers -t '2件で一覧が終わる'` で、追加したテストだけを実行できます。

:::

[SQLiteの複数列によるページ送り](https://www.sqlite.org/rowvalue.html)
