---
title: "自分のメモだけを読み書きする"
---

AとBがそれぞれ「買い物」というメモを作りました。Bの一覧には1件だけ表示されます。では、BがAのメモのURLを直接開いたらどうなるでしょうか。

一覧からAのメモを除いても、URLを直接指定したときに読めては困ります。`workers/app.ts` でリクエストを受け取ってから `workers/repository.ts` でSQLを実行するまで、どこで持ち主を確認するのかを追います。

## 個人メモの公開範囲と応答

本書では非公開の個人メモを扱います。共有や管理者による閲覧は想定しません。持ち主は自分のメモを読み書きでき、他の利用者からは存在を確認できないようにします。

| 状況 | 応答 | この本での理由 |
| --- | --- | --- |
| 利用者を確認できない | 401 | 認証が必要 |
| 自分のメモを取得した | 200 | 本人に表示できる |
| 他の人のメモを指定した | 404 | 存在しない場合と同じ応答にする |
| IDが存在しない | 404 | 自分が読めるメモに該当しない |

権限がないことを認証済みの利用者に伝えるときは、`403 Forbidden` も使えます。たとえば、誰でも読めるページを管理者だけが編集できる場合です。

個人のメモは存在するかどうかもほかの利用者に知らせたくありません。そこでBがAのメモを指定したときは、存在しないIDを指定したときと同じ404を返します。

## 検証した利用者IDで所有者を絞る

第14章で `d1Memos(c.env.DB, payload.data.sub)` に渡したのは、トークンを検証して得た利用者のIDです。ここで所有者を決めるので、各ハンドラーで所有者のIDを指定し直す必要はありません。

```mermaid
flowchart TD
  T["検証済みの sub は B"] --> R["B 用のリポジトリを作る"]
  R --> L["一覧・検索<br/>owner_id = B"]
  R --> F["取得・更新・削除<br/>owner_id = B かつ id が一致"]
  R --> C["作成<br/>owner_id に B を記録"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class T primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class R support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class L,F,C neutral
```

ハンドラーが `c.var.repo` を読めるのは、その前のミドルウェアが `c.set('repo', ...)` を呼んでいるからです。`Variables` に型を書いても、ミドルウェアの実行順までは保証されません。一覧と詳細のどちらでも実行されるか、リクエストを送って確かめます。

### IDを指定して1件読む

ハンドラーがパスから受け取るのはメモのIDです。IDが存在しない場合も、別の人のメモを指定した場合も、検索結果が空なら同じ `missing` を返します。

```ts
  .get('/memos/:id', async (c) => {
    const memo = await c.var.repo.find(c.req.param('id'))
    if (!memo) return c.json(missing, 404)
    return c.json(memo, 200)
  })
```

リポジトリのSQLにはメモのIDと所有者の両方を条件に書きます。

```ts
    find(id) {
      return db.prepare(
        'SELECT ' + columns + ' FROM memos WHERE owner_id = ? AND id = ?'
      ).bind(owner, id).first<Memo>()
    },
```

`owner` がBであれば、Aのメモは検索結果に出てきません。IDが推測しにくい形式であっても、この条件は必要です。

### 一覧の件数を制限する順序

第13章の `list()` では `WHERE owner_id = ?` に検索語とカーソルの条件を加えました。次の3件を新しい順に並べ、Bが1ページに2件ずつ表示する場合を考えます。

| 新しい順 | 持ち主 | タイトル |
| --- | --- | --- |
| 1 | A | 買い物 |
| 2 | A | 読書 |
| 3 | B | 買い物 |

全員のメモから新しい2件を選ぶと、どちらもAのメモです。その後でBのものだけを残すと、1ページ目は空になります。

先にBのメモに絞ってから件数を制限すれば、「買い物」が1件表示されます。この順序は次のページを示す `next` の有無にも影響します。

### 更新と削除の条件

表示時だけ所有者を調べても、変更用のSQLがIDしか条件にしなければ、別の経路から書き換えられてしまいます。`rename` と `remove` の両方を見てください。

```ts
    async rename(id, title) {
      try {
        return await db.prepare(
          'UPDATE memos SET title = ? WHERE owner_id = ? AND id = ? RETURNING ' + columns
        ).bind(title, owner, id).first<Memo>()
      } catch (err) {
        if (err instanceof Error &&
          err.message.includes('UNIQUE constraint failed: memos.owner_id, memos.title')) {
          return 'duplicate'
        }
        throw err
      }
    },

    async remove(id) {
      const result = await db.prepare(
        'DELETE FROM memos WHERE owner_id = ? AND id = ?'
      ).bind(owner, id).run()
      return result.meta.changes === 1
    },
```

`UPDATE ... RETURNING` は変更した行を返します。該当行がなければ `first()` は `null` です。削除時には `meta.changes` が1かどうかを見ます。どちらも、対象を読み出してから別のSQLで変更する手順を省けます。

タイトルを変更するときは、所有者とタイトルの一意制約に違反した場合だけ `'duplicate'` を返します。判定に使う例外メッセージはD1の実装に依存します。実行環境を更新したら `pnpm workers -t '重複する更新'` で、409が返り、元のタイトルが残ることを確認できます。

## ブラウザから呼び出す場合の設定

ブラウザ以外からの呼び出しでも所有者の確認は必要です。ここからは利用環境に応じて追加する、ブラウザやリクエストサイズに関する設定例です。今回のローカルテストには組み込んでいません。

### 別のオリジンから応答を読むためのCORS

画面とAPIでホスト名やポートが違うとき、ブラウザから応答を読めるようにする仕組みがCORSです。たとえば、指定の画面から `Authorization` 付きで呼びたい場合は、認証の前に次のような設定を置きます。

```ts
import { cors } from 'hono/cors'

app.use('/memos/*', cors({
  origin: 'https://app.example.com',
  allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}))
```

ブラウザは事前確認のために `OPTIONS` を送る場合があります。認証処理がこのリクエストを拒んでいないか、ブラウザのネットワーク欄で確認します。

### Cookieと本文のサイズ制限

ブラウザがCookieを自動で送る構成では、別サイトから意図せず状態変更のリクエストが送られる場合も検討します。`hono/csrf` は対象となるメソッドやコンテンツタイプが決まっています。自分のフォームがどの形式で送信されるかを確認してから適用します。

`bodyLimit()` は受け付ける本文全体の大きさを制限します。第6章でタイトルを100文字以内に制限していても、別のフィールドに大量のデータを入れて送ることはできます。2つの制限は単位も目的も違います。

レスポンスにセキュリティ関連のヘッダーを設定するには `secureHeaders()` を使います。

## 練習　Bが更新を試みた後の確認

BがAのメモに `PATCH` を送ると404が返りました。これだけで、Aのメモは変わっていないと判断できるでしょうか。

:::details 解答

応答を作る段階で404にしていても、すでに更新が実行された可能性があります。Aとして読み直し、元のタイトルと一致するか確かめます。次の実習では削除を試みた後にも、Aのメモが残っているかを調べます。

:::

[アクセス権限の確認](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)・[CORS](https://hono.dev/docs/middleware/builtin/cors)・[CSRF対策の対象](https://hono.dev/docs/middleware/builtin/csrf)・[本文のサイズ制限](https://hono.dev/docs/middleware/builtin/body-limit)
