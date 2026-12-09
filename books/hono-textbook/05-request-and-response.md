---
title: "RequestとResponseの扱い方"
---

ルートに一致したリクエストが Handler へ届くと、次に行うのは「リクエストから必要な値を取り出すこと」と「適切なステータスコード・ヘッダー・形式でレスポンスを返すこと」です。Hono の `c.req` とレスポンス生成 API は Web 標準の `Request` / `Response` を薄く包んでおり、短い記述で安全に扱えます。

ここでは `c.req` の全主要メソッド、レスポンスヘルパーの使い分け、Cookie API、そして **Hono v5 で厳格化された型と実行時仕様** を1つずつ確認します。

## c.reqとWeb標準Requestの関係

Context（`c`）が持つ `c.req` は Hono 独自の `HonoRequest` オブジェクトです。よく使う読み取り処理を便利メソッドとして提供しつつ、元の標準 `Request` インスタンスにも `c.req.raw` からいつでもアクセスできます。また `c.req.method`（`'GET'` など）、`c.req.url`（完全な URL）、`c.req.path`（`/memos/42` のようなパス部分）もプロパティとして参照できます。

## パス・クエリ・ヘッダーの読み取りAPI

### c.req.param()（パスパラメータ）

キーを指定すると `string`（任意パラメータ `:id?` は `string | undefined`）、引数なしで呼ぶとルートに定義されたすべてのパスパラメータをオブジェクトで返します。

```ts
app.get('/users/:userId/memos/:memoId', (c) => {
  const userId = c.req.param('userId');
  const allParams = c.req.param(); // { userId: string, memoId: string }
  return c.json({ userId, allParams });
});
```

### c.req.query() と c.req.queries()（クエリ文字列）

`GET /memos?q=hono&tag=ts&tag=v5` のようなクエリ文字列を読むには、`c.req.query()`（単一値）と `c.req.queries()`（同名キーの配列）を使い分けます。

```ts
app.get('/memos', (c) => {
  const q = c.req.query('q');          // 'hono' | undefined
  const tags = c.req.queries('tag');   // ['ts', 'v5'] | undefined
  const all = c.req.query();           // v5: Record<string, string | undefined>
  const allMulti = c.req.queries();    // v5: Record<string, string[] | undefined>
  return c.json({ q, tags, all, allMulti });
});
```

Hono v5 の変更点：引数なしの `c.req.query()` / `c.req.queries()` の戻り値型に `undefined` が含まれるようになりました。存在しないキーを参照したときの型と実態を一致させる改善なので、`const page = all.page ?? '1'` のようにフォールバックを書きます。

### c.req.header()（HTTPヘッダー）

HTTP ヘッダー名は大文字・小文字を区別しません。キーを渡すときは `c.req.header('Authorization')` でも `c.req.header('authorization')` でも取得できます。一方、引数なしの `c.req.header()` で全ヘッダーをオブジェクト取得した場合は、すべてのキーが小文字になります。

```ts
app.get('/inspect', (c) => {
  const auth = c.req.header('Authorization');   // string | undefined
  const allHeaders = c.req.header();            // キーはすべて小文字
  const ua = allHeaders['user-agent'];
  return c.json({ hasAuth: Boolean(auth), ua });
});
```

## リクエストボディの読み取りAPI

ボディを読むメソッドはすべて非同期（`Promise`）です。送信される `Content-Type` に合わせて選びます。

| メソッド | 主な `Content-Type` | 戻り値型 | 用途 |
|---|---|---|---|
| `c.req.json<T>()` | `application/json` | `Promise<unknown>`（型引数なし時） | JSON API の入力 |
| `c.req.text()` | `text/plain` など | `Promise<string>` | プレーンテキスト・Webhook 署名検証用生文字列 |
| `c.req.parseBody()` | `application/x-www-form-urlencoded` / `multipart/form-data` | `Promise<BodyData>` | HTML フォーム送信・ファイルアップロード（`File`） |
| `c.req.arrayBuffer()` / `blob()` | バイナリ全般 | `Promise<ArrayBuffer>` / `Promise<Blob>` | 画像・PDF・バイナリ処理 |

### c.req.json() の v5 変更点と壊れたJSONへの対処

Hono v5 では `c.req.json()` の戻り値が `Promise<any>` から `Promise<unknown>` へ変わりました。外部から届く JSON が期待どおりの形である保証はないため、`any` のままプロパティへアクセスする危険なコードがコンパイル時点で止まるようになっています。

```ts
// NG: v5 では unknown 型のためコンパイルエラーになる
app.post('/bad', async (c) => {
  const body = await c.req.json();
  return c.json({ title: body.title });
});

// OK: 壊れた JSON に備えつつ、実務では第7章の Zod バリデーションで検証する
app.post('/memos', async (c) => {
  const body: unknown = await c.req.json();
  if (typeof body !== 'object' || body === null || !('title' in body)) {
    return c.json({ error: { code: 'INVALID_BODY', message: 'title が必要です' } }, 400);
  }
  return c.json({ title: String(body.title) }, 201);
});
```

クライアントが構文エラーの JSON（例：`{"title":`）を送ってきた場合、`await c.req.json()` は `SyntaxError` を投げます。第7章の `zValidator('json', ...)` を使えば壊れた JSON も自動で `400` として処理できます。

### Hono v5 の単一ボディキャッシュ仕様

標準の `Request` ストリームは一度消費すると二度読めませんが、Hono の `HonoRequest` は内部でボディをキャッシュします。Hono v5 ではこのキャッシュが「テキストまたはバイト列の単一ソース」に整理され、たとえば Middleware と Handler の両方で `await c.req.json()` を呼んでも同じオブジェクト参照が返るようになりました。なお Webhook の HMAC 署名検証のように元の生文字列が必要なときは `await c.req.text()` で読み込みます。

### フォームとファイルの読み取り（c.req.parseBody）

HTML フォームや `multipart/form-data` のアップロードは `c.req.parseBody()` でまとめて取得できます。複数ファイルや複数チェックボックスがある場合は `{ all: true }` オプションを渡すと配列として受け取れます。

```ts
app.post('/upload', async (c) => {
  const body = await c.req.parseBody();
  const file = body['avatar'];
  if (file instanceof File) {
    return c.json({ name: file.name, size: file.size, type: file.type });
  }
  return c.json({ error: { code: 'FILE_REQUIRED', message: 'ファイルが必要です' } }, 400);
});
```

## レスポンスの組み立てAPI

Handler は最終的に Web 標準の `Response` を返す必要があります。Hono は主要な形式ごとに短いヘルパーメソッドを備えており、適切な `Content-Type` ヘッダーを自動で付けてくれます。

```mermaid
flowchart LR
  H["Handler"] --> J["c.json(data, 200 / 201)<br/>application/json"]
  H --> T["c.text(str, 200)<br/>text/plain"]
  H --> HT["c.html(markup, 200)<br/>text/html"]
  H --> B["c.body(null, 204)<br/>空ボディ / バイナリ"]
  H --> R["c.redirect('/login', 302)<br/>Location ヘッダー"]
  H --> Raw["new Response(...)<br/>標準オブジェクト直接返却"]
```

### 各ヘルパーの使い分け

```ts
app.get('/json', (c) => c.json({ ok: true }, 200));
app.get('/text', (c) => c.text('plain text', 200));
app.get('/html', (c) => c.html('<h1>Hello</h1>', 200));
app.delete('/memos/:id', (c) => c.body(null, 204));
app.get('/old-path', (c) => c.redirect('/new-path', 301));
app.get('/missing', (c) => c.notFound()); // app.notFound() ハンドラーを呼び出す
```

外部 API のレスポンスをそのまま中継したい場合や特殊なストリームを返す場合は、ヘルパーを使わず `return new Response(body, { status: 200, headers: ... })` を直接返してもそのまま動きます。

### c.status() と c.header()

ステータスコードは `c.json(data, 201)` の第2引数で渡すのが最も型安全です（第16章の Hono RPC でもステータスごとの型推論が効きます）。事前にステータスをセットする `c.status(201)` もありますが、通常は第2引数指定を優先します。

レスポンスヘッダーを追加・上書きしたいときは `c.header()` を使います。同名のヘッダー（`Set-Cookie` や `Vary` など）を上書きせず追記したい場合は第3引数に `{ append: true }` を渡します。

```ts
app.get('/cached', (c) => {
  c.header('Cache-Control', 'public, max-age=60');
  c.header('Vary', 'Accept-Encoding', { append: true });
  return c.json({ data: 'cached' });
});
```

:::message
Hono v5 の重要な変更：`c.json(undefined)` や関数・Symbol のように JSON 化できない値を渡すと、v4 では空ボディを返していましたが、v5 では Web 標準の `Response.json()` に合わせて `TypeError` が投げられます。ボディなしの応答には必ず `c.body(null, 204)` を使ってください。
:::

## Cookieの読み書きとv5の署名仕様

Cookie は `Set-Cookie` ヘッダーを手書きせず、`hono/cookie` のヘルパーを使います。セキュリティ属性（`httpOnly`・`secure`・`sameSite`）を型付きオプションで指定できます。

```ts
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';

app.post('/preferences', (c) => {
  setCookie(c, 'theme', 'dark', {
    httpOnly: true,   // JavaScript の document.cookie から読めなくする
    secure: true,     // HTTPS 通信時のみ送信する
    sameSite: 'Lax',  // クロスサイト送信を制限する
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
  return c.json({ theme: getCookie(c, 'theme') });
});

app.delete('/preferences', (c) => {
  deleteCookie(c, 'theme', { path: '/' });
  return c.body(null, 204);
});
```

改ざん検知が必要な場合は HMAC-SHA256 による署名付き Cookie（`setSignedCookie` / `getSignedCookie`）を使います。

```ts
import { getSignedCookie, setSignedCookie } from 'hono/cookie';

app.post('/session', async (c) => {
  await setSignedCookie(c, 'sid', 'sess-123', c.env.COOKIE_SECRET, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
  });
  return c.body(null, 204);
});

app.get('/session', async (c) => {
  // 改ざんされている場合は false、未設定の場合は undefined を返す
  const sid = await getSignedCookie(c, c.env.COOKIE_SECRET, 'sid');
  return c.json({ sid: sid || null });
});
```

Hono v5 の変更点：署名付き Cookie の署名対象に、値だけでなく Cookie 名も含まれるようになりました。別の Cookie 値を差し替える攻撃を防ぐ改善ですが、v4 以前で発行済みの署名付き Cookie は検証に失敗（`false`）するため、移行時は再発行フローを想定しておきます。

次章ではリクエスト単位の状態を保持する Context（Bindings と Variables）と、前後に共通処理を差し込む Middleware の仕組みを詳しく学びます。
