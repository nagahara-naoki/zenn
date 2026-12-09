---
title: "RoutingとHTTPの基本設計"
---

Routing は、届いた HTTP リクエストの **メソッド** とパスを見て「どの Handler 関数を実行するか」を決定する仕組みです。API の分かりやすさはルーティング設計で大きく決まります。ここでは Hono のすべてのルーティング API（`app.get()`・`app.post()`・`app.put()`・`app.patch()`・`app.delete()`・`app.all()`・`app.on()`）、パラメータの取り方、登録順の罠、そして Hono v5 のワイルドカード規則までを1つずつ詳しく確認します。

## RoutingとHandlerの役割分担

HTTP リクエストが Hono に届くと、まず Router がメソッドとパスを照合し、一致した Handler（`(c) => Response` の関数）へ処理を引き渡します。

```mermaid
flowchart TD
  Req["HTTP Request<br/>GET /memos/42"] --> Router["Hono SmartRouter<br/>(RegExpRouter + TrieRouter)"]
  Router --> M1{"Method & Path 照合"}
  M1 -->|"GET /memos"| H1["一覧取得 Handler"]
  M1 -->|"GET /memos/:id"| H2["詳細取得 Handler<br/>c.req.param('id') = '42'"]
  M1 -->|"POST /memos"| H3["新規作成 Handler"]
  M1 -->|"一致なし"| NF["app.notFound() -> 404"]
```

REST API の基本原則は、パスで対象リソース（名詞）を表し、HTTP メソッドで操作（動詞）を表すことです。`/getMemos` や `/deleteMemo` のようにパスへ動詞を混ぜるのではなく、`/memos` や `/memos/:id` に対してメソッドを切り替えます。

## HTTPメソッド別の登録API

Hono には標準 HTTP メソッドに対応する登録メソッドが用意されています。安全性（サーバーの状態を変えないか）と冪等性（同じリクエストを何度送っても結果が同じになるか）を意識して使い分けます。

| メソッド | Hono API | 安全性 | 冪等性 | 主な用途 |
|---|---|:---:|:---:|---|
| `GET` | `app.get(path, handler)` | ○ | ○ | リソースの取得（一覧・詳細） |
| `POST` | `app.post(path, handler)` | × | × | 新規作成、非冪等なアクション実行 |
| `PUT` | `app.put(path, handler)` | × | ○ | リソース全体の置き換え（または指定 ID での作成） |
| `PATCH` | `app.patch(path, handler)` | × | △ | リソースの一部フィールドだけを更新 |
| `DELETE` | `app.delete(path, handler)` | × | ○ | リソースの削除 |

### app.get() と app.post()

`app.get()` はデータの読み取りに使います。サーバーの状態を変更しない前提のため、ブラウザや CDN によるキャッシュ対象にもなります。`app.post()` は新しいリソースを作成するときに使い、成功時は `201 Created` を返すのが一般的です。

```ts
import { Hono } from 'hono';

const app = new Hono();

app.get('/memos', (c) => {
  return c.json({ items: [] });
});

app.post('/memos', async (c) => {
  const body = await c.req.json();
  return c.json({ id: crypto.randomUUID(), body }, 201);
});
```

### app.put() と app.patch() の違い

更新処理で迷いやすいのが `PUT` と `PATCH` の使い分けです。

- `PUT /memos/:id` はリソース全体を新しい内容で丸ごと置き換えます。送らなかったフィールドは初期化または削除される前提です。
- `PATCH /memos/:id` は送られたフィールドだけを更新します。たとえばタイトルだけ変えたい、ピン留め状態だけ切り替えたいといった実務の更新 API では `PATCH` がよく使われます。

```ts
app.put('/memos/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  return c.json({ id, replaced: body });
});

app.patch('/memos/:id', async (c) => {
  const id = c.req.param('id');
  const patch = await c.req.json();
  return c.json({ id, patched: patch });
});
```

### app.delete()

`app.delete()` は指定リソースの削除に使います。削除後に返すボディが不要なら `204 No Content`（`c.body(null, 204)`）を返します。

```ts
app.delete('/memos/:id', (c) => {
  const id = c.req.param('id');
  return c.body(null, 204);
});
```

### app.all() と app.on()

複数のメソッドをまとめて同じ Handler で処理したい場合は `app.on()` を使います。第1引数にメソッド名（または配列）、第2引数にパス（または配列）を渡せるため、カスタムメソッドや `GET` / `HEAD` の共用に向いています。

```ts
// 特定メソッドの組み合わせを登録
app.on(['GET', 'HEAD'], '/health', (c) => c.json({ status: 'ok' }));

// 複数パスへ同じ Handler を登録
app.on('GET', ['/v1/ping', '/v2/ping'], (c) => c.text('pong'));

// すべての HTTP メソッドに一致
app.all('/debug/*', (c) => c.text(`Method: ${c.req.method}`));
```

### HEADとOPTIONSの扱い

監視ツール（ヘルスチェック）は `HEAD` リクエストを送ることがあります。Hono は `app.get('/health', ...)` を登録すると `HEAD /health` にも自動で応答し、ボディだけを取り除いてヘッダーとステータスを返します。

一方、`OPTIONS` はブラウザが CORS のプリフライトリクエストとして自動送信します。第15章で扱う `hono/cors` を適用しておけば Hono が適切な `OPTIONS` 応答を自動で返すため、通常は自分で `app.options()` を書く必要はありません。

## パスパラメータ・任意パラメータ・正規表現

URL の一部を動的な値として受け取る仕組みがパスパラメータです。`:パラメータ名` の形式で定義し、Handler 内で `c.req.param('名前')` から読み取ります。

```ts
// 単一パラメータ
app.get('/memos/:id', (c) => {
  const id = c.req.param('id'); // string
  return c.json({ id });
});

// 複数パラメータ（引数なしで全件オブジェクトを取得可能）
app.get('/users/:userId/memos/:memoId', (c) => {
  const { userId, memoId } = c.req.param();
  return c.json({ userId, memoId });
});

// 任意パラメータ（末尾に ? を付けると省略時も一致する）
app.get('/archive/:year?', (c) => {
  const year = c.req.param('year') ?? 'latest'; // string | undefined
  return c.json({ year });
});

// 正規表現による制約（:name{pattern}）
app.get('/items/:code{[A-Z0-9]{4}}', (c) => {
  return c.json({ code: c.req.param('code') });
});
```

正規表現ルートは便利ですが、複雑な入力規則をパス定義へ詰め込みすぎるとルートが読みにくくなり、エラー時のレスポンスも一律の `404` になってしまいます。形式チェック（UUID や文字数制限など）は原則として第7章の Zod バリデーション（`400 Bad Request`）へ任せるのが保守しやすい設計です。

## Hono v5のワイルドカード統一ルール

`*` を使うワイルドカードルートは、静的ファイル配信やフォールバックに便利です。Hono v4 ではルーター実装によって細かい一致結果が異なるケースがありましたが、Hono v5 ではすべてのルーターでワイルドカードの解釈が統一されました。

| ルートパターン | テストするパス | v5 での一致 | ルールのポイント |
|---|---|:---:|---|
| `/files/*` | `/files/a/b.txt` | 一致 | 以降のサブパス全体を受け取る |
| `/x*/y` | `/x/y`、`/xz/y` | 一致 | セグメント末尾の `*` は0文字以上に一致する |
| `/x*y` | `/xay` | 不一致 | セグメント途中の `*` はワイルドカードとして解釈されない |
| `/wild/*/card` | `/wild//card` | 不一致 | 単独セグメント `*` は空でない1セグメントにのみ一致 |
| `/files/*/:name?` | — | 非サポート | ワイルドカード直後の任意パラメータは v5 で廃止 |

## ルート登録順の落とし穴（悪い例 vs 良い例）

Hono は登録した順番にルートを評価します。具体的な静的パスと動的パラメータ（`:id`）の順番を間違えると、意図した Handler に永遠に到達しなくなります。

```ts
// NG: :id が先にあるため /memos/pinned も id = "pinned" として吸われる
app.get('/memos/:id', (c) => c.json({ id: c.req.param('id') }));
app.get('/memos/pinned', (c) => c.json({ filter: 'pinned' }));

// OK: 具体的な静的パスを先に書き、動的パラメータやワイルドカードを後に書く
app.get('/memos/pinned', (c) => c.json({ filter: 'pinned' }));
app.get('/memos/:id', (c) => c.json({ id: c.req.param('id') }));
```

「静的パス → 制約付きパラメータ → 一般パラメータ（`:id`） → ワイルドカード（`*`）」の順に並べる習慣を付けておくと事故を防げます。

## strictモードと末尾スラッシュ

`new Hono()` のデフォルト設定は `{ strict: true }` です。この状態では `/memos` と `/memos/` は別のルートとして扱われます。

```ts
// strict: false にすると /memos と /memos/ を同一視する
const looseApp = new Hono({ strict: false });
```

URL の正規化（キャッシュや SEO・ログ集計の一貫性）の観点からは、特別な理由がない限りデフォルトの `strict: true` のまま「末尾スラッシュなし」で統一するのが安全です。

## パスとクエリの使い分け・Handlerに書きすぎない原則

設計時に迷いやすい「パスパラメータ vs クエリ文字列」の基準は明確です。

- リソースを1件特定する識別子 → パスパラメータ（`/memos/:id`）
- 一覧の絞り込み・検索・並び替え・ページ指定 → クエリ文字列（`/memos?q=hono&sort=createdAt&limit=20`）

また、ルートファイルに書く Handler は「入力を受け取り、処理を呼び出し、レスポンスを返す」という薄い変換役に留めます。SQL や複雑な条件分岐を `app.get()` のコールバックへ直接積み上げないことが、第10章のルート分割や第11章の層分離へスムーズにつなげるコツです。

次章では Handler の中核となる Request の読み取りと Response の組み立てに入り、`c.req` とレスポンスヘルパーの各 API、そして Hono v5 で厳格化された型と実行時挙動を詳しく学びます。
