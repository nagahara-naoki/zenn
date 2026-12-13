---
title: "JWTで利用者を確かめる"
---

第12章のテストでは利用者のIDに `'demo'` を指定しました。実際のAPIでリクエストの本文に `{"ownerId":"A"}` と書くだけでAになれるとしたら、誰でも他人のメモを操作できてしまいます。

そこで、メモAPIは本人確認を済ませた認証サービスが発行するトークンを検証し、利用者を特定します。手元ではテストの中でトークンを発行します。利用者登録やパスワードの照合はこのサンプルの範囲外です。

## 認証と認可

Bが正しくログインできても、それだけでAのメモを削除してよいことにはなりません。

リクエストを送ってきたのがBだと確かめる手続きが**認証**です。そのBが指定されたメモを操作してよいかを決めるのが**認可**です。

```mermaid
sequenceDiagram
  participant T as テスト用の発行処理
  participant C as 呼び出し側
  participant H as Hono
  participant D as D1
  T-->>C: 利用者Aのトークン
  C->>H: GET /memos と認証ヘッダー
  H->>H: 署名・発行元・宛先・期限を確認
  alt 利用者を確認できた
    H->>D: Aのメモを検索
    D-->>H: 対象の行
    H-->>C: 200
  else 検証できなかった
    H-->>C: 401
  end
```

## JWTの署名とペイロード

本書で使うJWT（JSON Web Token）は、署名方式などを示すヘッダー、利用者や期限を示すペイロード、署名の3つから成ります。呼び出し側は `Authorization: Bearer ...` の形でトークンを送ります。

署名を検証すると、発行後に値が書き換えられていないかを確かめられます。ただし、この例のペイロードは暗号化されていません。鍵がなくても読めるので、パスワードやほかのサービスのトークンは含めません。

| 項目 | この例の値 | APIが確かめること |
| --- | --- | --- |
| `sub` | `A` または `B` | メモの所有者として使える空でない文字列か |
| `iss` | `memo-auth` | 想定する発行元か |
| `aud` | `memo-api` | この例で合意した宛先が含まれるか |
| `exp` | UNIX時刻を秒で表した数値 | 期限を過ぎていないか |

発行元の `memo-auth` は本人確認を担当し、宛先の `memo-api` はリクエストを処理します。同じ `memo-auth` が写真サービス宛てに発行したトークンを考えてみましょう。署名が正しくても、宛先の `aud` は `memo-api` と一致しません。このため発行元と宛先を別々に検証します。

### テストの中だけでトークンを発行する

`workers/memos.test.ts` で使う関数です。`sign` は `hono/jwt` から読み込んでいます。

```ts
async function token(sub: string, seconds = 900) {
  const exp = Math.floor(Date.now() / 1000) + seconds
  return sign({ sub, exp, iss: 'memo-auth', aud: 'memo-api' }, bindings.JWT_SECRET, 'HS256')
}
```

`Date.now()` はミリ秒なので、1,000で割って秒にします。`900` は15分を表します。これはテストのために選んだ値で、利用者が実際にログインを続けられる時間はサービスによって異なります。

署名方式は `HS256` です。テストでは毎回 `bindings.JWT_SECRET` に新しい値を用意します。固定の利用者を指定してトークンを発行するのはテストの中だけで、アプリに発行用のルートはありません。

## Honoのミドルウェアで検証する

`workers/app.ts` から認証部分を抜き出します。`jwt()` を呼ぶ時点で、API側の設定から検証用の鍵とアルゴリズムを指定します。

```ts
app.use('/memos/*', (c, next) => {
  return jwt({
    secret: c.env.JWT_SECRET,
    alg: 'HS256',
    verification: { iss: 'memo-auth', aud: 'memo-api' },
  })(c, next)
})
```

`jwt(...)(c, next)` と括弧が2組続くのは、最初の `jwt(...)` がミドルウェアを返すからです。リクエストが届いてから `c.env.JWT_SECRET` を読み、その鍵で検証するミドルウェアを作り、現在の `Context` を表す `c` と `next` を渡して実行します。

検証に成功すると、次のミドルウェアは `c.get('jwtPayload')` でペイロードを読み取れます。ここでメモAPIが必要とする項目を確かめます。

```ts
app.use('/memos/*', async (c, next) => {
  const payload = z.object({
    sub: z.string().min(1),
    exp: z.number(),
  }).safeParse(c.get('jwtPayload'))
  if (!payload.success) {
    return c.json({ error: { code: 'INVALID_TOKEN' } }, 401)
  }
  c.set('repo', d1Memos(c.env.DB, payload.data.sub))
  await next()
})
```

`exp` があるときだけ期限を調べると、期限が書かれていないトークンを拒めません。本書では期限のないトークンも拒否するため、スキーマで `exp` を必須にしています。すべての検証に成功した場合だけ `sub` を使ってリポジトリを作ります。

### JWTを扱う関数とミドルウェア

| API | 用途 |
| --- | --- |
| `sign()` | 発行側でトークンを作る。実習ではテストだけで使う |
| `verify()` | ルートの外などでトークンを検証し、ペイロードを得る |
| `decode()` | 中身を読んで調べる。署名を検証しないため、認証の判断には使わない |
| `jwt()` | Honoのルートに検証を組み込む |

## 期限切れのトークンと401

第12章までの準備が済んでいれば、`pnpm workers -t '期限'` を実行してください。テストでは待ち時間を作らずに、初めから期限を過去に設定します。

```ts
it('トークンがない場合と期限切れなら401', async () => {
  expect((await app.request('/memos', {}, bindings)).status).toBe(401)
  expect((await request(await token('A', -60), '/memos')).status).toBe(401)
})
```

この2つに加え、発行元や宛先が異なるトークン、期限の記載がないトークン、`sub` が空文字のトークンでも401になることを確かめています。

### ログアウト後のトークン

認証状態をどこに保存するかと、リクエストで何を送るかは別の判断です。たとえば、ブラウザがCookieでセッションIDを送り、サーバー側で有効なセッションを調べる形もあります。この方式ではセッションを削除すれば、その後の利用を止められます。

署名と有効期限だけを検証する方式では、ログアウトして手元のトークンを消しても、すでに発行したトークンの期限は変わりません。すぐに無効にする要件があれば、失効状態を確かめる手段も必要です。

:::details v4から署名付きCookieを引き継ぐ場合

Honoの `setSignedCookie()` と `getSignedCookie()` を使う場合、v5では名前も署名の対象です。v4で発行したCookieは同じ鍵でも検証に失敗します。検証できない値を信用せず、必要に応じて再認証した上で新しいCookieを発行します。JWTの署名とは別の仕組みです。

:::

## 練習　BのトークンでAのメモを開く

テストの中で `token('A')` と `token('B')` を発行します。どちらも期限内のときに、BのトークンでAのメモを取得しようとすると、認証は成功するでしょうか。

:::details 解答

トークンが正しければBとしての認証は成功します。JWTを検証しただけでは、別の人のメモは検索結果から除かれません。Aのメモを読めるかどうかは、次章で扱う認可で決まります。

:::

[HonoのJWTミドルウェア](https://hono.dev/docs/middleware/builtin/jwt)・[JWTヘルパー](https://hono.dev/docs/helpers/jwt)・[JWTの運用上の注意点](https://www.rfc-editor.org/rfc/rfc8725.html)
