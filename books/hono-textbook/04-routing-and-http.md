---
title: "RoutingとHTTPの基本設計"
---

前章では `GET /health` と `GET /tasks` を動かしました。実際の Web API ではデータの取得だけでなく作成・更新・削除があり、URL には ID などの可変部分が含まれます。

Routing は「届いた HTTP メソッドとパスを見て、どの Handler へ渡すか」を決める仕組みです。HTTP メソッドの使い分けと Hono のパス設計ルールを整理しながら、タスク詳細取得のルートを追加します。

## HTTPメソッドとパスによる操作表現

REST API の基本はパスで「対象のリソース」を表し、HTTP メソッドで「操作」を表すことです。同じ `/tasks` でもメソッドが変われば別の処理になります。

| メソッド | 意味 | タスク管理 API での例 | Hono の登録メソッド |
|---|---|---|---|
| `GET` | 取得する（状態を変えない） | `GET /tasks`, `GET /tasks/:id` | `app.get()` |
| `POST` | 新しく作成する | `POST /tasks` | `app.post()` |
| `PUT` | リソース全体を置き換える | `PUT /tasks/:id` | `app.put()` |
| `PATCH` | リソースの一部を更新する | `PATCH /tasks/:id` | `app.patch()` |
| `DELETE` | 削除する | `DELETE /tasks/:id` | `app.delete()` |

タスク管理 API では「完了フラグだけ変える」「タイトルだけ変える」といった部分更新が自然なため、更新には `PATCH` を採用します。また、複数のメソッドをまとめて登録したいときは `app.on(['GET', 'HEAD'], '/health', ...)`、全メソッドに一致させたいときは `app.all()` を使います。

## リクエストからHandlerへの振り分け

Hono はデフォルトで `SmartRouter`（高速な `RegExpRouter` と柔軟な `TrieRouter` の組み合わせ）を使い、メソッドとパスの組み合わせから実行すべき Handler を高速に選び出します。

```mermaid
flowchart TD
  Req["HTTP Request<br/>GET /tasks/task-1"] --> Router["Hono Router"]
  Router --> M1{"Method & Path 一致?"}
  M1 -->|"GET /tasks"| H1["一覧 Handler"]
  M1 -->|"GET /tasks/:id"| H2["詳細 Handler<br/>param('id') = 'task-1'"]
  M1 -->|"POST /tasks"| H3["作成 Handler"]
  M1 -->|"一致なし"| NF["404 Not Found"]
```

## パスパラメータとクエリ文字列の使い分け

URL の一部を変数として受け取るには `:id` のようにコロンを付けます。

```ts:src/index.ts
app.get('/tasks/:id', (c) => {
  const id = c.req.param('id');
  const task = tasks.find((item) => item.id === id);

  if (!task) {
    return c.json({ message: 'Task not found' }, 404);
  }

  return c.json({ task });
});
```

複数のパラメータがある `/users/:userId/tasks/:taskId` では、引数なしの `c.req.param()` で `{ userId, taskId }` をまとめて取得できます。末尾に `?` を付けた `/tasks/:status?` のような任意パラメータも書けますが、実務では次のように役割を分けると API の意味が明快になります。

- パスパラメータ（`/tasks/:id`）：どのリソースかを一意に特定する値
- クエリ文字列（`/tasks?completed=false&page=2`）：絞り込み、検索、並び替え、ページ指定などの取得条件

## ワイルドカード・正規表現・登録順

広いパスに一致させたいときは `*`（ワイルドカード）、形式を制限したいときは `:id{[a-z0-9-]+}` のように正規表現を使えます。

```ts
// 具体的なルートを先に書く
app.get('/tasks/summary', (c) => c.json({ total: tasks.length }));
app.get('/tasks/:id', (c) => c.json({ id: c.req.param('id') }));

// フォールバックや広いワイルドカードは後ろに置く
app.get('/files/*', (c) => c.text('file route'));
```

Hono は **ルートを登録順に評価** します。もし `/tasks/:id` を `/tasks/summary` より先に書くと、`GET /tasks/summary` も `id = "summary"` として `:id` に吸い込まれてしまいます。また、Hono v5 ではすべてのルーターでワイルドカードの解釈が統一されました。

| ルートパターン | パス例 | Hono v5 の一致結果 | ポイント |
|---|---|:---:|---|
| `/x*/y` | `/x/y`、`/xz/y` | 一致 | セグメント末尾の `*` は空文字にも一致する |
| `/x*y` | `/xay` | 不一致 | セグメント途中の `*` はワイルドカードではない |
| `/wild/*/card` | `/wild//card` | 不一致 | 単独セグメント `*` は空でない1セグメントに一致 |
| `/files/*/:name?` | — | 非サポート | ワイルドカード直後の任意パラメータは v5 で廃止 |

:::message
パスパラメータの厳密な文字種チェックを正規表現ルートに詰め込みすぎると、ルート定義が読みにくくなります。Routing は「どこへ振り分けるか」に専念させ、詳しい入力検証は第7章の Zod バリデーション層へ任せるのがきれいです。
:::

## 末尾スラッシュとstrictモード

Hono のデフォルト設定（`strict: true`）では、`/tasks` と `/tasks/` は別のパスとして厳密に区別されます。API 設計ではどちらかに統一するのが基本なので、特別な理由がなければ `strict: true` のままにし、末尾スラッシュなしでそろえます（`hono/trailing-slash` ミドルウェアで正規化する方法もあります）。

## 動作確認

追加した `GET /tasks/:id` を Hono CLI で確認してみます。存在する ID と存在しない ID の両方を試すと、ステータスコードの切り替わりがすぐにわかります。

```sh
pnpm hono request /tasks/task-1
pnpm hono request /tasks/unknown
```

`/tasks/unknown` では `status: 404` が返ります。現在のエラー形式はまだ仮の `{ message: 'Task not found' }` ですが、第8章で API 全体で統一されたエラー構造へ整えます。

次章では `c.req` でクエリ・ヘッダー・JSON ボディを安全に読み取る方法と、レスポンスの組み立て方を学びます。Hono v5 で `c.req.json()` が `unknown` を返すようになった意味も確認します。
