---
title: "Cloudflare D1にメモを保存する"
---

第11章のテストで使った `Map` をCloudflare D1に置き換えます。メモを作ったら、別のSQLで同じメモを読み出し、**保存した内容と読み出した内容が一致するか**を確かめます。

Cloudflare Workersはアプリの実行環境で、そこから使えるSQLiteベースのデータベースがCloudflare D1です。テストはローカルのWorkersで実行します。Cloudflareのアカウントや本番用データベースは不要です。

## 1. 保存と読み取りのテスト

[サンプルのディレクトリ](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)で第1章のインストールを済ませたら、次を実行します。

```sh
pnpm types
pnpm check
pnpm workers -t '保存した行'
```

`pnpm types` が設定ファイルから `worker-configuration.d.ts` を生成し、`pnpm check` がサンプル全体の型を確認します。最後のコマンドで「保存した行を別の問い合わせで読める」というテストが1件成功すれば、データベースを使える状態です。

次は `workers/memos.test.ts` の該当箇所です。作成の戻り値と検索の結果を照合し、同じタイトルで2度目の作成も試します。

```ts
it('保存した行を別の問い合わせで読める', async () => {
  const repo = d1Memos(env.DB, 'demo')
  const memo = await memoService(repo).create('読書')
  expect(memo).not.toBeNull()
  expect(await repo.find(memo!.id)).toEqual(memo)
  expect(await memoService(repo).create('読書')).toBeNull()
})
```

`'demo'` はテストで使う利用者のIDです。第14章で、トークンを検証してこの値を決める仕組みを学びます。

## 2. `env.DB` とD1の設定

テストに登場した `env.DB` の `DB` は `workers/wrangler.jsonc` で指定した名前です。設定にはもう一つ、`memos` という名前もあります。

```jsonc:workers/wrangler.jsonc
{
  "$schema": "../node_modules/wrangler/config-schema.json",
  "name": "memo-workbook",
  "main": "app.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [
    { "binding": "DB", "database_name": "memos", "database_id": "local-only" }
  ]
}
```

`database_name` の `memos` はデータベース自体の名前です。`binding` の `DB` はプログラムからそのデータベースを参照するときの名前です。実行環境のリソースとコードで使う名前を結び付ける仕組みを**バインディング**と呼びます。

`local-only` は本書のローカルテスト専用の値です。

```mermaid
flowchart TD
  W["wrangler.jsonc の binding は DB"] --> E["Workers から渡される環境"]
  E --> H["ハンドラーでは c.env.DB"]
  E --> T["テストでは env.DB"]
  H --> R["d1Memos に渡す"]
  T --> R
  R --> D["D1 の memos テーブル"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class W,E primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class D support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class H,T,R neutral
```

第5章の `c.var` にはリクエストの処理中に登録した値が入ります。一方、`c.env` に値を渡すのはアプリを呼び出した実行環境です。Honoに型を書くだけではデータベースは用意されません。

`binding` を `MEMO_DB` に変えると、テスト側でも `env.MEMO_DB` と書く必要があります。試したら `DB` に戻し、`pnpm types` を再実行してください。型エラーが出たときは、設定ファイル、生成した型、コードで参照する名前の3つを見比べます。

:::details 公式スターターから始めた場合

[Honoの公式手順](https://hono.dev/docs/getting-started/cloudflare-workers)では、WorkersのスターターにViteと `cf` を使います。本書はWranglerを使う例で、設定を `workers/wrangler.jsonc` にまとめています。スターターに `cloudflare.config.ts` がある場合は、その環境に合う方法でバインディングを設定してください。両方の設定ファイルを作る必要はありません。

:::

## 3. メモを保存するテーブル

テーブルを作成するSQLは `workers/migrations/0001_memos.sql` にあります。番号を付けて変更を順に適用できるようにしたファイルをマイグレーションと呼びます。

```sql:workers/migrations/0001_memos.sql
CREATE TABLE memos (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_id, title)
);

CREATE INDEX memos_by_owner_time
  ON memos (owner_id, created_at DESC, id DESC);
```

テーブルの1行がメモ1件にあたります。`id` は行を特定する主キーで、`owner_id` はメモの持ち主です。

`NOT NULL` を指定した列には `NULL` を保存できません。ただし、空文字列も値の一つです。空白だけのタイトルを防ぐには第6章の検証も必要です。

第11章で決めたタイトルの重複を防ぐ条件が `UNIQUE (owner_id, title)` です。持ち主とタイトルの組み合わせに注目してください。

| id | owner_id | title | 結果 |
| --- | --- | --- | --- |
| 1 | A | 買い物 | 保存できる |
| 2 | B | 買い物 | 保存できる |
| 3 | A | 買い物 | 1行目と持ち主もタイトルも同じなので重複 |

`title` だけに `UNIQUE` を付けると、Aが「買い物」を使った時点でBも同じタイトルを使えなくなります。2列を組み合わせると、重複するのは3行目だけです。

日時にはサービスで作ったUTCのISO文字列を使います。すべてを同じ書式でそろえ、第13章で新しい順に読み出します。末尾のインデックスは、ある利用者のメモを日時とIDの順で探すときに使います。

## 4. 追加と読み取りのSQL

`workers/repository.ts` の前半です。この関数は対象の所有者を受け取り、その人のメモを扱う操作を返します。以降のメソッドは省略しています。

```ts
import type { Memo, MemoRepository } from '../src/service.ts'

const columns = 'id, title, created_at AS createdAt'

export function d1Memos(db: D1Database, owner: string): MemoRepository {
  return {
    async insert(memo) {
      const result = await db.prepare(
        'INSERT INTO memos (id, owner_id, title, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(owner_id, title) DO NOTHING'
      ).bind(memo.id, owner, memo.title, memo.createdAt).run()
      return result.meta.changes === 1
    },

    find(id) {
      return db.prepare(
        'SELECT ' + columns + ' FROM memos WHERE owner_id = ? AND id = ?'
      ).bind(owner, id).first<Memo>()
    },
```

`prepare()` はSQL文を用意し、`bind()` は `?` に左から値を渡します。タイトルに引用符が含まれていても、SQLの構文とデータを分けて扱えます。

メモを追加するときは `run()` を使います。同じ人が同じタイトルをすでに使っていれば、`ON CONFLICT(owner_id, title) DO NOTHING` によって行を追加せずに処理を終えます。

このとき、変更した行数を表す `changes` は0です。そこで `insert` は `false` を返し、第11章のサービスが `null` を返します。指定した制約と関係のない失敗は重複として扱いません。

`first()` は条件に合う最初の1行を返します。見つからなければ `null` です。

`created_at AS createdAt` は、データベースの列名をアプリで使う名前に合わせる指定です。`first<Memo>()` の型引数だけでは列名が変わらないため、冒頭のテストで戻り値全体を比較しています。

## 5. テストにも同じマイグレーションを使う

テスト専用の `CREATE TABLE` を別に用意すると、実際のマイグレーションを変更し忘れてもテストが成功するかもしれません。そこで、テストの設定ファイルからも同じSQLを読み込みます。

```ts:vitest.workers.config.ts
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './workers/wrangler.jsonc' },
      miniflare: {
        bindings: { MIGRATIONS: await readD1Migrations('./workers/migrations') },
      },
    }),
  ],
  test: { include: ['workers/*.test.ts'] },
}))
```

`readD1Migrations()` が読み込んだSQLは、テスト用の `MIGRATIONS` に入ります。

`workers/memos.test.ts` ではVitestの `beforeEach` でテストごとにデータベースを準備します。`env` は `cloudflare:workers` から、`reset` と `applyD1Migrations` は `cloudflare:test` から読み込みます。

```ts
beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.MIGRATIONS)
})
```

### テストごとにデータベースを初期化する理由

本書のローカル環境でページ送りのテストを追加したとき、`UNIQUE constraint failed: memos.id` というエラーが出ました。最初に一度だけマイグレーションを適用していたため、同じファイルで先に実行したテストのデータが残っていたのです。

たとえば前のテストでIDが `1` のメモを作ると、次のテストで別の利用者が同じIDを使っても、テーブル全体で一意の `id` が重複します。次のテストだけを実行すれば成功するのに、まとめて実行すると失敗します。

そこで、`it()` ごとに `reset()` でローカルテストの保存領域を初期化し、テーブルを作り直します。同じテストの中で `POST` してから `GET` する間や、第16章で利用者を切り替える間は、データが残ります。

`pnpm workers` で動かすテスト用DBと、手動で起動する開発環境のDBは別です。テストで作った「読書」が次の開発サーバーから見えなくても、保存が失敗したとは限りません。

### エラー別の確認箇所

| 症状 | 最初に見る場所 |
| --- | --- |
| `D1Database` という型が見つからない | `pnpm types` の成功と生成したファイル |
| `no such table: memos` | マイグレーションの場所と `beforeEach` |
| `no such column` | SQLが使う列と作成済みのテーブル定義 |
| 保存できたが `find` が `null` | 渡したIDと `owner` の組み合わせ |

## 練習　別の利用者が同じタイトルを使う

最初のテストの中で、`d1Memos(env.DB, 'other')` を使い、同じ「読書」を登録してみてください。

:::details 解答

```ts
const other = d1Memos(env.DB, 'other')
const another = await memoService(other).create('読書')
expect(another).not.toBeNull()
expect(await other.find(memo!.id)).toBeNull()
```

所有者が違えば「読書」をもう1件保存できます。一方、`find` は所有者も条件に含めて検索するので、`other` から `demo` のメモは見つかりません。登録できることと、相手のメモを読めないことを別々に確かめてください。

:::

[Cloudflare D1のSQL実行方法](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)・[WorkersでのVitest設定](https://developers.cloudflare.com/workers/testing/vitest-integration/configuration/)
