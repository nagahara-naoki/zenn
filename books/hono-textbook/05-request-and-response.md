---
title: "RequestとResponseの扱い方"
---

Handler の仕事は届いたリクエストから値を取り出し、適切なステータスコードと形式のレスポンスを返すことです。Hono の `c.req` とレスポンスメソッドの基本に加え、Hono v5 で厳格化された型と挙動を確認します。

## リクエストデータの読み取り

Hono の `c.req` は標準の `Request` をラップし、クエリ・ヘッダー・JSON ボディなどを短い記述で取り出せるようにします。

```ts
import { Hono } from 'hono';

const app = new Hono();

app.post('/memos', async (c) => {
  const tag = c.req.query('tag');                // string | undefined
  const tags = c.req.queries('tag');             // string[] | undefined
  const auth = c.req.header('Authorization');    // 大文字・小文字を区別しない
  const body: unknown = await c.req.json();      // v5 では unknown 型

  return c.json({ tag, tags, hasAuth: Boolean(auth), body }, 201);
});
```

JSON 以外のボディもメソッドを切り替えるだけで扱えます。プレーンテキストなら `await c.req.text()`、HTML フォームやファイル送信（`multipart/form-data`）なら `await c.req.parseBody()`、元の標準オブジェクトが欲しいときは `c.req.raw` を参照します。

### Hono v5での変更点（unknown・クエリ型・ボディキャッシュ）

Hono v5 では型安全性とメモリ効率を高める3つの変更が入りました。

- `c.req.json()` の戻り値が `Promise<any>` から `Promise<unknown>` に変わりました。型を決め打ちせず、第7章の Zod バリデーションで検証してから使う流れを徹底できます。
- 引数なしの `c.req.query()` と `c.req.queries()` の戻り値がそれぞれ `Record<string, string | undefined>` と `Record<string, string[] | undefined>` になりました（`noUncheckedIndexedAccess` との整合性を確保）。
- `HonoRequest` がボディを単一のキャッシュ（テキストまたはバイト列）で保持するようになり、`c.req.json()` を複数回呼んでも同じオブジェクト参照を返します。

## レスポンスの組み立てとステータスコード

レスポンスを返すときは、データ形式に合ったヘルパーメソッドを選び、第2引数で HTTP ステータスコードを指定します。

```mermaid
flowchart LR
  H["Handler"] --> J["c.json(data, 200 / 201)<br/>application/json"]
  H --> T["c.text(str, 200)<br/>text/plain"]
  H --> B["c.body(null, 204)<br/>204 No Content"]
  H --> R["c.redirect('/login', 302)<br/>Location ヘッダー"]
```

```ts
app.get('/health', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ status: 'ok' }, 200);
});

app.delete('/memos/:id', (c) => {
  return c.body(null, 204);
});
```

よく使うステータスコードの使い分けは次のとおりです。

| コード | 意味 | 主な使いどころ |
|---|---|---|
| `200 OK` | 成功（ボディあり） | `GET` の取得、`PATCH` / `PUT` の更新結果 |
| `201 Created` | 新規作成に成功 | `POST` によるリソース作成 |
| `204 No Content` | 成功（ボディなし） | `DELETE` の完了 |
| `400 Bad Request` | 入力不正 | バリデーション失敗、不正な JSON |
| `401` / `403` | 未認証 / 権限不足 | トークン欠落（401）、他人のリソース操作（403） |
| `404 Not Found` | 対象なし | 指定 ID のデータが存在しない |

:::message
Hono v5 では `c.json(undefined)` や関数・Symbol のように JSON 化できない値を渡すと `TypeError` が投げられます。空のレスポンスを返したいときは `c.body(null, 204)` を明示してください。
:::

## Cookieとヘッダーの操作

レスポンスヘッダーは `c.header('X-Request-Id', id)` で追加でき、第3引数 `{ append: true }` を渡すと同名のヘッダーを上書きせず追記できます。Cookie は `hono/cookie` のヘルパーを使うと属性指定を安全に書けます。

```ts
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';

app.post('/theme', (c) => {
  setCookie(c, 'theme', 'dark', {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 60 * 60 * 24,
  });
  return c.json({ current: getCookie(c, 'theme') });
});

app.delete('/theme', (c) => {
  deleteCookie(c, 'theme', { path: '/' });
  return c.body(null, 204);
});
```

署名付き Cookie（`setSignedCookie` / `getSignedCookie`）も用意されています。Hono v5 では署名対象に Cookie の値だけでなく Cookie 名も含まれるようになり、別名 Cookie への差し替え攻撃を防ぎます（v4 以前で発行した署名付き Cookie は検証に失敗するため再発行が必要です）。

次章ではリクエスト処理の前後に横断的な処理を差し込む Middleware と、Handler 間でデータを共有する Context の型設計を学びます。
