---
title: "Requestの読み取りとResponseの組み立て"
---

Web API の仕事はリクエストから必要なデータを取り出し、処理結果に応じたレスポンスを返すことです。Hono の Handler ではこの入出力をすべて `Context`（`c`）経由で扱います。

`c.req` による入力の読み取りと `c.json()` などによるレスポンス生成の基本を整理します。Hono v5 では `c.req.json()` や `c.req.query()` の型がより厳密になったため、その理由もあわせて確認します。

## HonoRequestと生のRequest

`c.req` は Web 標準の `Request`（`c.req.raw`）を薄く包んだ `HonoRequest` です。よく使うメソッドは次のとおりです。

| 取り出したいもの | メソッド | 戻り値のポイント（Hono v5） |
|---|---|---|
| パスパラメータ | `c.req.param('id')` | `string`（引数なしで全パラメータのオブジェクト） |
| クエリ文字列 | `c.req.query('q')` | `string \| undefined`（引数なしは `Record<string, string \| undefined>`） |
| 同名クエリ（配列） | `c.req.queries('tag')` | `string[] \| undefined` |
| ヘッダー | `c.req.header('Authorization')` | `string \| undefined`（大文字小文字を区別しない） |
| JSON ボディ | `await c.req.json()` | `Promise<unknown>`（型引数 `<T>` を渡せる） |
| テキスト / フォーム | `await c.req.text()` / `parseBody()` | 文字列やフォームデータ（ファイル含む） |
| 元の Request | `c.req.raw` | Web 標準の `Request` インスタンス |

## クエリ文字列とヘッダー

クエリ文字列の値はすべて文字列として届きます。`?page=2` でも数値の `2` ではなく文字列の `"2"` です。

```ts
app.get('/tasks', (c) => {
  const completed = c.req.query('completed'); // string | undefined
  const tags = c.req.queries('tag'); // string[] | undefined

  // 引数なしでまとめて取得する場合も、値は string | undefined
  const query = c.req.query();
  const keyword = query.q ?? '';

  return c.json({ completed, tags, keyword });
});
```

Hono v5 から、引数なしの `c.req.query()` は `Record<string, string | undefined>` を返します。キーが存在しない可能性を型レベルで明示することで、`query.q.trim()` のような実行時エラーをコンパイル時に防げるようになりました。

ヘッダーを読むときは `c.req.header('Authorization')` のように名前を指定します。引数なしで全ヘッダーを取得すると、キーはすべて小文字になります。

## JSONボディの読み取り

タスク作成のようにクライアントから JSON を受け取るときは `await c.req.json()` を使います。

```ts
type CreateTaskInput = {
  title: string;
};

app.post('/tasks', async (c) => {
  // v5 では型引数なしだと unknown になる
  const raw = await c.req.json();

  // 一時的に型引数を渡すこともできるが、実行時の検証はされない
  const body = await c.req.json<CreateTaskInput>();

  return c.json({ received: raw, title: body.title }, 201);
});
```

Hono v5 で **`c.req.json()` の戻り値が `Promise<any>` から `Promise<unknown>` に変わった**のには理由があります。ネットワーク越しに届く JSON は実行時に何が入っているか保証できないため、検証なしで `body.title` と書いてコンパイルが通るのは危険だからです。

ここでは読み取りの仕組みをつかむために `c.req.json<T>()` も紹介しますが、実務では第7章で学ぶ Zod バリデーションと `c.req.valid('json')` を使って実行時の検証と型付けを同時に行います。

## HonoRequestのボディキャッシュ

Web 標準の生の `Request`（`c.req.raw`）はボディがストリームになっており、一度読み切ると消費されます。一方で Hono の `HonoRequest` は Middleware（バリデーションなど）と Handler の両方で安全にボディを扱えるよう、内部でボディを単一のソース（テキストまたはバイト列）としてキャッシュします。

```mermaid
flowchart LR
  Raw["c.req.raw<br/>Web標準 Request<br/>(ストリームは1回消費)"] --> Cache["HonoRequest 内部キャッシュ<br/>単一ソース(text / bytes)を保持"]
  Cache --> J["c.req.json()<br/>同一オブジェクトを返す"]
  Cache --> T["c.req.text()"]
  Cache --> V["c.req.valid('json')<br/>Validator経由の検証済み値"]
```

同じ JSON ボディを何度もパースし直す必要はありません。検証済みデータが必要なら Validator を通し、手元の Handler 内で使うなら変数へ受けて再利用します。`c.req.raw` を直接消費したあとに `c.req.json()` を呼ぶとストリーム消費済みで失敗するため、読み取りは `c.req` に統一します。

## Responseの組み立て

Hono のレスポンス用メソッドは適切な `Content-Type` ヘッダーを付けた Web 標準 `Response` を返します。

| メソッド | 主な用途 | 例 |
|---|---|---|
| `c.json(data, status, headers)` | JSON API レスポンス | `return c.json({ task }, 201)` |
| `c.text(text, status)` | プレーンテキスト | `return c.text('ok')` |
| `c.html(html, status)` | HTML 文字列や JSX | `return c.html('<h1>Tasks</h1>')` |
| `c.body(data, status)` | 204 No Content やバイナリ | `return c.body(null, 204)` |
| `c.redirect(url, status)` | リダイレクト（既定 302） | `return c.redirect('/docs', 301)` |

ステータスコードやヘッダーは、`c.json(body, 201, { 'X-Resource': 'task' })` のようにまとめて渡す方法と、`c.status(201)` や `c.header(...)` で事前に設定する方法の2通りがあります。RPC クライアントへステータスコードの型を正確に伝えたい場合は、第16章で見るように `c.json(body, 201)` と第2引数で明示するのがおすすめです。

:::message alert
Hono v5 では `c.json(undefined)` や関数・`Symbol` など JSON にシリアライズできない値を渡すと、Web 標準の `Response.json()` と同じく **`TypeError` がスロー**されます。空ボディを返したい場合は `c.body(null, 204)` を使ってください。
:::

## Cookieの読み書き

Cookie は `hono/cookie` ヘルパーで扱えます。認証用途で使う場合は `httpOnly`、`secure`、`sameSite` の指定が欠かせません。

```ts
import { getCookie, setCookie } from 'hono/cookie';

app.get('/preferences', (c) => {
  const theme = getCookie(c, 'theme') ?? 'light';
  return c.json({ theme });
});

app.post('/preferences', (c) => {
  setCookie(c, 'theme', 'dark', {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
  });
  return c.json({ ok: true });
});
```

改ざん検知が必要な署名付き Cookie（`setSignedCookie()` / `getSignedCookie()`）では、Hono v5 から Cookie 名と値の両方をまとめて署名する仕様になり、別名の Cookie への差し替え攻撃を防げるようになっています。

## Hono CLIでのPOST確認

`hono request` は `-X` でメソッド、`-d` で JSON ボディを指定できます。オブジェクトや配列の JSON を渡すと `Content-Type: application/json` が自動で付くため、確認が軽快です。

```sh
pnpm hono request /tasks -X POST -d '{"title":"Requestを読む"}'
```

次章では `Context` のもう2つの柱である `Bindings`・`Variables` と、共通処理を整理する Middleware を学びます。
