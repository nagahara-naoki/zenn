---
title: "ミドルウェアはいつ動くのか"
---

メモの一覧と詳細の両方で、リクエストごとにIDを付けてログに記録したいとします。各ハンドラーに同じ処理を書くと、ルートを増やすたびに書き忘れがないか確かめる必要があります。

こうした共通の処理をまとめるのが**ミドルウェア**です。`src/requests.ts` の `/trace` を使って、ハンドラーを呼び出す前と後にどんな処理ができるかを調べます。

## `await next()` とログの順序

IDを付けるのは `import { requestId } from 'hono/request-id'` で読み込んだ `requestId()` です。続くミドルウェアとハンドラーのログはどんな順番で表示されるでしょうか。

```ts
app.use('/trace', requestId())
app.use('/trace', async (c, next) => {
  console.log('before')
  await next()
  console.log('after', c.res.status)
})
app.get('/trace', (c) => {
  console.log('handler')
  return c.json({ requestId: c.get('requestId') })
})
```

```sh
pnpm exec hono request /trace src/requests.ts
```

CLIのJSONとは別に、次の3行が表示されます。

```text
before
handler
after 200
```

`before` を出力したミドルウェアが `await next()` を実行すると、Honoは次に登録したハンドラーを呼び出します。これが2行目の `handler` です。

ハンドラーが `c.json()` で応答を返すと、ミドルウェアは `await next()` の次の行から処理を再開します。ここではもう `c.res` に応答があるので、ログに `after 200` とステータスも記録できます。

JSONの本文にある `requestId` と `x-request-id` ヘッダーも見比べてください。どちらも組み込みの `requestId()` が用意した同じ文字列です。もう一度コマンドを実行すると、新しいIDに変わります。

## 2つのミドルウェアの実行順

次の図では `/trace` の例と順序を変え、先に時間の計測を始めてからIDを付けて記録します。応答が返ると、呼び出したときとは逆の順番で処理が再開します。

```mermaid
sequenceDiagram
  participant Client
  participant M1 as 時間計測
  participant M2 as IDの付与
  participant H as Handler

  Client->>M1: Request
  Note over M1: 前処理: 開始時刻を記録
  M1->>M2: await next()
  Note over M2: 前処理: ID を生成
  M2->>H: await next()
  H-->>M2: Response 生成 (c.res へ格納)
  Note over M2: 後処理: ID をログに記録
  M2-->>M1: 制御が戻る
  Note over M1: 後処理: 処理時間を計算してログ出力
  M1-->>Client: Response
```

たとえば認証にかかる時間も測るなら、計測用のミドルウェアを認証より先に登録します。認証に成功した後の処理だけを測るなら、順番を入れ替えます。

### 外側にもログを追加する

`src/requests.ts` の `app.use('/trace', requestId())` の直前に次の処理を追加し、`pnpm exec hono request /trace src/requests.ts` をもう一度実行してください。

```ts
app.use('/trace', async (c, next) => {
  console.log('outer before')
  await next()
  console.log('outer after', c.res.status)
})
```

```text
outer before
before
handler
after 200
outer after 200
```

追加した関数がログを出すのは最初と最後です。末尾の2行には同じ応答のステータスを記録するので、どちらにも200が表示されます。

外側の `await next()` が終わるときには、内側の `after` もすでに出力されています。つまり外側で測ると、ハンドラーの実行時間に内側のミドルウェアの後処理も含まれます。次の例を試す前に、追加した `outer` の処理を取り除いてください。

### ハンドラーを呼ばずに応答を返す

メンテナンス中の応答を試すには、`app.get('/trace', ...)` の手前に次の処理を追加します。`next` を受け取らず、その場で応答を返します。

```ts
app.use('/trace', (c) => {
  return c.json({ error: { code: 'MAINTENANCE' } }, 503)
})
```

もう一度実行すると `before` と `after 503` だけが記録されます。メンテナンス中の応答を返した時点で、後ろのハンドラーは呼ばれません。すでに実行を始めた外側のミドルウェアには処理が戻るので、`after 503` は残ります。

Honoでは関数を抜けるだけで次の処理が始まることはありません。先に進む分岐では `await next()` を呼び、そこで終える分岐では応答を返します。確認したら、今追加した3行を外してください。

## 同じリクエストの中で値を共有する

サーバーは、あるリクエストがデータベースの応答を待つ間に別のリクエストを処理できます。たとえば開始時刻をファイルの先頭で宣言した変数に入れると、待っている間に別のリクエストがその値を上書きしてしまいます。

ハンドラーの中だけで使う値はローカル変数に、ミドルウェアからハンドラーへ渡す値はリクエストごとの `Context` に保存します。

`c.set('name', value)` で登録した値は、同じリクエストを処理している間、`c.get('name')` または `c.var.name` で読み取れます。変数の名前と値の型は `Variables` で宣言できます。

```ts
import { Hono } from 'hono'

type Env = { Variables: { startedAt: number } }
const app = new Hono<Env>()

app.use('*', async (c, next) => {
  c.set('startedAt', performance.now())
  await next()
})

app.get('/elapsed', (c) => {
  const ms = performance.now() - c.var.startedAt
  return c.json({ ms })
})
```

`Variables` はTypeScriptに型を伝えるための宣言です。`startedAt` に実際の開始時刻を入れるのは `c.set()` です。試しにミドルウェアのパスを `/other/*` に変えると、`/elapsed` へのリクエストでは `c.set()` が実行されず、開始時刻を取得できなくなります。

| 値の例 | 読み方 | 用意する場所 |
| --- | --- | --- |
| リクエストID | `c.get('requestId')` | そのリクエストを受けたミドルウェア |
| 開始時刻 | `c.var.startedAt` | 自分で登録した `c.set()` |
| D1への接続 | `c.env.DB` | Workersの設定。第12章で接続する |

### `createMiddleware()` でファイルを分ける

開始時刻を記録する処理を別のファイルに移すときは、`createMiddleware()` に関数を渡すと `c` や `next` の型を推論できます。

```ts
import { createMiddleware } from 'hono/factory'

type Env = { Variables: { startedAt: number } }
export const startTimer = createMiddleware<Env>(async (c, next) => {
  c.set('startedAt', performance.now())
  await next()
})
```

呼び出し側では `app.use('*', startTimer)` と登録します。対象を絞るなら第1引数を変えます。リクエストIDのようにすでに同じ機能が提供されている場合は、組み込みのミドルウェアから探すとよいでしょう。

## 練習　応答を返すまでの時間を測る

`src/requests.ts` で `before` と `after` を出しているミドルウェアを置き換え、実行時間を表示してください。開始時刻をハンドラーで使わない場合、`c.set()` は必要でしょうか。

:::details 解答

同じ関数の中で開始時刻を読めるので、ローカル変数だけで足ります。

```ts
app.use('/trace', async (c, next) => {
  const start = performance.now()
  await next()
  const elapsed = performance.now() - start
  console.log(c.res.status, elapsed.toFixed(2), 'ms')
})
```

ここで計測しているのは、次の処理を呼んでから応答が用意されるまでです。ネットワーク越しに最後の1バイトが届くまでの時間は含みません。

:::

[ミドルウェアの実行順](https://hono.dev/docs/concepts/middleware)・[Contextの変数](https://hono.dev/docs/api/context)
