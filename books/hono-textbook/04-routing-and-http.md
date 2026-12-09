---
title: "RoutingとHTTPの基本設計"
---

Routing は届いた HTTP メソッドとパスを見て、どの Handler へ処理を渡すかを決める仕組みです。HTTP メソッドの使い分けと Hono のパス設計ルールを最小コードで整理します。

## HTTPメソッドとパスによる操作表現

REST API の基本はパスで「対象のリソース」を表し、HTTP メソッドで「操作」を表すことです。同じ `/memos` でもメソッドが変われば別の処理になります。

| メソッド | 意味 | パス例 | Hono の登録メソッド |
|---|---|---|---|
| `GET` | 取得する（状態を変えない） | `GET /memos`, `GET /memos/:id` | `app.get()` |
| `POST` | 新しく作成する | `POST /memos` | `app.post()` |
| `PUT` | リソース全体を置き換える | `PUT /memos/:id` | `app.put()` |
| `PATCH` | リソースの一部を更新する | `PATCH /memos/:id` | `app.patch()` |
| `DELETE` | 削除する | `DELETE /memos/:id` | `app.delete()` |

複数のメソッドをまとめて登録したいときは `app.on(['GET', 'HEAD'], '/health', ...)`、全メソッドに一致させたいときは `app.all()` を使います。

## リクエストからHandlerへの振り分け

Hono はデフォルトで `SmartRouter`（高速な `RegExpRouter` と柔軟な `TrieRouter` の組み合わせ）を使い、メソッドとパスから実行すべき Handler を選び出します。

```mermaid
flowchart TD
  Req["HTTP Request<br/>GET /memos/42"] --> Router["Hono Router"]
  Router --> M1{"Method & Path 一致?"}
  M1 -->|"GET /memos"| H1["一覧 Handler"]
  M1 -->|"GET /memos/:id"| H2["詳細 Handler<br/>param('id') = '42'"]
  M1 -->|"POST /memos"| H3["作成 Handler"]
  M1 -->|"一致なし"| NF["404 Not Found"]
```

## パスパラメータ・任意パラメータ・登録順

URL の一部を変数として受け取るには `:id` のようにコロンを付け、複数パラメータは引数なしの `c.req.param()` でまとめて取得できます。

```ts
import { Hono } from 'hono';

const app = new Hono();

// 具体的なルートは :id より先に書く
app.get('/memos/pinned', (c) => c.json({ filter: 'pinned' }));

// パスパラメータ（任意パラメータは末尾に ?）
app.get('/memos/:id', (c) => c.json({ id: c.req.param('id') }));
app.get('/users/:userId/memos/:memoId', (c) => c.json(c.req.param()));

// 正規表現による制約やワイルドカード
app.get('/items/:code{[A-Z0-9]+}', (c) => c.json({ code: c.req.param('code') }));
app.get('/files/*', (c) => c.text('file route'));
```

Hono は **ルートを登録順に評価** します。もし `/memos/:id` を `/memos/pinned` より先に書くと、`GET /memos/pinned` も `id = "pinned"` として `:id` に一致してしまいます。

リソースの特定にはパスパラメータ（`/memos/:id`）、絞り込みや検索条件にはクエリ文字列（`/memos?q=hono&limit=20`）を使うと URL の役割が明快になります。細かい形式チェックは正規表現ルートへ詰め込まず、第7章の Zod バリデーション層へ任せるのが読みやすい設計です。

## Hono v5のワイルドカード仕様とstrictモード

Hono v5 ではすべてのルーターでワイルドカードの解釈が統一されました。

| ルートパターン | パス例 | Hono v5 の一致結果 | ポイント |
|---|---|:---:|---|
| `/x*/y` | `/x/y`、`/xz/y` | 一致 | セグメント末尾の `*` は空文字にも一致する |
| `/x*y` | `/xay` | 不一致 | セグメント途中の `*` はワイルドカードではない |
| `/wild/*/card` | `/wild//card` | 不一致 | 単独セグメント `*` は空でない1セグメントに一致 |
| `/files/*/:name?` | — | 非サポート | ワイルドカード直後の任意パラメータは v5 で廃止 |

また、Hono のデフォルト設定（`strict: true`）では `/memos` と `/memos/` は別のパスとして厳密に区別されます。特別な理由がなければ `strict: true` のまま末尾スラッシュなしで統一します。

次章では `c.req` によるクエリ・ヘッダー・JSON ボディの読み取りとレスポンスの組み立て方を学びます。Hono v5 で `c.req.json()` が `unknown` を返すようになった意味も確認します。
