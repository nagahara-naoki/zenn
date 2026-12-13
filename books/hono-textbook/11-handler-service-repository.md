---
title: "保存先を変えると、どこを書き換えるのか"
---

第8章で作ったアプリを再起動すると、`Map` は空になり、保存したメモを読み返せません。データベースに保存するように変えるとき、ルートや入力の検証も書き直す必要があるでしょうか。

まず、`src/service.ts` と `test/service.test.ts` で、保存先によって変わる処理を切り分けます。ここまではデータベースがなくても試せます。

## メモの保存処理を分ける

第8章の作成ハンドラーが担当していた仕事を、順番に並べます。

| 作業 | 保存先を変えるとどうなるか |
| --- | --- |
| 検証済みのタイトルを読む | `c.req.valid('json')` のまま |
| IDと作成日時を用意する | これまでと同じ方法でよい |
| メモを記録する | `store.set()` をデータベースへの書き込みに変える |
| 作成したメモを返す | 成功時は201とJSONのまま |

主に変わるのは3行目の「メモを記録する」です。メモを渡すだけで保存できる関数を用意すれば、呼び出し側にSQLを書く必要はありません。このようにデータの読み書きをまとめた部分を**リポジトリ**（Repository）と呼びます。

HTTPの入出力はハンドラー（Handler）が、メモを作成する手順はサービス（Service）が担当します。メモを作るとき、この3つの間で値は次のように移ります。

```mermaid
flowchart TD
  H["ハンドラー<br/>c.req.valid から title を読む"] --> S["サービス<br/>ID と作成日時を付ける"]
  S --> I["リポジトリの insert にメモを渡す"]
  I --> T["テスト用の Map"]
  I --> DB["Cloudflare D1"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class H,S primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class I support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class T,DB neutral
```

この2つの保存先のうち、1回の呼び出しで使うのはどちらか一方です。

## 保存の成否とタイトルの重複

ここからはメモAPIに「同じ人が同じタイトルのメモを2件作ることはできない」というルールを加えます。別の人なら同じタイトルを使えます。

このルールは本書の例に固有のものです。同じ人が同名のメモをいくつも持てるようにするなら、重複の判定と第12章の一意制約を一緒に外します。

リポジトリで使える操作とそれぞれの戻り値を `src/service.ts` に定義します。

```ts
export type Memo = { id: string; title: string; createdAt: string }
export type Cursor = Pick<Memo, 'id' | 'createdAt'>
export type Filter = { q: string; limit: number; after?: Cursor }

export interface MemoRepository {
  insert(memo: Memo): Promise<boolean>
  find(id: string): Promise<Memo | null>
  list(filter: Filter): Promise<Memo[]>
  rename(id: string, title: string): Promise<Memo | null | 'duplicate'>
  remove(id: string): Promise<boolean>
}
```

`insert` は保存できたら `true`、同じ人のタイトルと重なったら `false` です。接続が切れたときには例外を伝えます。どちらも `false` にすると、障害が起きたときに「別のタイトルにしてください」と伝えてしまいます。

`find` は指定したメモが見つからなければ `null` を返します。`rename` は、変更するメモが見つからない場合は `null`、変更後のタイトルが別のメモと重なる場合は `'duplicate'` を返します。

`Cursor` は前のページの末尾の情報です。第13章のページ送りで使います。

## サービスでメモを作る

同じファイルの `memoService()` のうち、まず `create` を見てください。`page` の処理は第13章で詳しく扱います。

```ts
export function memoService(repo: Pick<MemoRepository, 'insert' | 'list'>) {
  return {
    async create(title: string) {
      const memo = {
        id: crypto.randomUUID(),
        title,
        createdAt: new Date().toISOString(),
      }
      return (await repo.insert(memo)) ? memo : null
    },
    async page(filter: Filter) {
      const rows = await repo.list({ ...filter, limit: filter.limit + 1 })
      const items = rows.slice(0, filter.limit)
      const last = items.at(-1)
      const next = rows.length > filter.limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null
      return { items, next }
    },
  }
}
```

`create` の引数は検証済みのタイトルです。`Context` を渡す設計にすると、単体テストにもHTTPのデータが必要になります。文字列だけならテストからも、将来追加する一括登録の処理からも同じ関数を呼べます。

サービスは `insert` と `list` しか使いません。`Pick` で必要な2つだけを指定すると、テストのために削除や更新まで実装する手間が省けます。

## 同じタイトルを2回登録するテスト

次のテストはメモリ上の `Map` を使います。キーをタイトルにして、1人分の重複を表現しています。

```ts:test/service.test.ts
import { expect, it } from 'vitest'
import { memoService, type Memo } from '../src/service.ts'

it('入力のタイトルを保ち、保存先が拒否したときはnullを返す', async () => {
  const saved = new Map<string, Memo>()
  const service = memoService({
    async insert(memo) {
      if (saved.has(memo.title)) return false
      saved.set(memo.title, memo)
      return true
    },
    async list() { return [...saved.values()] },
  })
  const first = await service.create('買い物')
  expect(first?.title).toBe('買い物')
  expect(await service.create('買い物')).toBeNull()
  expect([...saved.values()]).toEqual([first])
})
```

```sh
pnpm exec vitest run test/service.test.ts
```

2回目の `create` が `null` を返し、最初のメモだけが残っていれば成功です。サービスのコードに `if (テスト中)` といった条件は要りません。このように、使う保存先を引数で渡す方法を依存注入と呼びます。

このテストから分かるのは、保存先が重複を知らせたときにサービスが正しい値を返すことです。本当のSQLが重複を検出するかは別に確かめます。

## 保存結果に応じたステータスコード

`create()` が返すのは `Memo` か `null` です。その結果を受け取って、201か409かを決めるのはハンドラーです。次は第12章以降で使う `workers/app.ts` の作成ルートです。

```ts
  .post('/memos', validateTitle, async (c) => {
    const memo = await memoService(c.var.repo).create(c.req.valid('json').title)
    if (!memo) return c.json(duplicate, 409)
    return c.json(memo, 201)
  })
```

`c.var.repo` はリクエストを送った人のメモだけを扱うリポジトリです。保存処理は第12章で、利用者を特定する方法は第14・15章で説明します。まず `create` の結果とHTTPの応答の対応を見てください。

| 保存先の結果 | サービスの結果 | HTTPの応答 |
| --- | --- | --- |
| `insert` が `true` | 作ったメモ | 201と作成済みのメモ |
| `insert` が `false` | `null` | 409と `DUPLICATE_TITLE` |
| 接続障害で例外が発生 | 例外が呼び出し元へ伝わる | 第7章の `onError` が500を返す |

接続障害で例外が発生すると、処理は `if (!memo)` まで進みません。`await` で受け取った例外をすべて `null` に変えてしまうと、タイトルの重複と接続障害を区別できなくなります。

### 接続障害のテスト

次のテストではデータベースを止めずに、保存処理が例外を投げる状況を再現できます。`test/service.test.ts` の末尾に追加できます。

```ts
it('保存できなかった原因を重複として扱わない', async () => {
  const service = memoService({
    async insert() { throw new Error('DB unavailable') },
    async list() { return [] },
  })
  await expect(service.create('買い物')).rejects.toThrow('DB unavailable')
})
```

`pnpm exec vitest run test/service.test.ts` で前のテストと一緒に実行します。重複なら `null` が返り、障害なら例外が呼び出し元に伝わります。保存先を変えた後も、この2つを区別できるか確かめましょう。

## 同時に届いた2件のリクエスト

先にタイトルを検索し、見つからなければ保存する手順を想像してください。最初の書き込みが終わる前に、もう一方の処理が同じタイトルを検索すると、両方が「まだない」と判断します。

そこで、保存時に同じ人の同名メモが2件できないよう、データベースにも条件を設定します。第12章ではタイトルが重複したときのSQLの実行結果から、`insert` が `false` を返すまでを追います。

## 練習　サービスを分ける基準

`GET /health` と `GET /memos/:id` にも専用のサービスを用意する必要があるでしょうか。

:::details 本書での判断

`GET /health` は決まったJSONを返すため、ハンドラーにそのまま書きます。メモの詳細も、所有者を限定したリポジトリから1件を受け取り、200か404を選ぶだけなら直接呼び出せます。第15章ではこの方法を使います。

複数の保存処理をまとめる場合や、同じ判断を複数のルートで使い始めたときに、サービスにまとめる価値が出てきます。

:::
