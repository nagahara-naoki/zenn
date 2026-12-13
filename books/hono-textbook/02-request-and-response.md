---
title: "リクエストが届いてから応答を返すまで"
---

`GET /health` が返した `{"status":"ok"}` を、もっと短く `ok` とだけ返すようにしたら、呼び出す側のコードも変わるでしょうか。

## 2つの応答を比べる

`src/requests.ts` には文字列を返す `GET /text` と第1章で試した `GET /health` があります。

```ts
const app = new Hono()
app.get('/text', (c) => c.text('ok'))
app.get('/health', (c) => c.json({ status: 'ok' }))
```

第1章ではファイル名を省略したので、CLIが `src/index.ts` を読み込みました。今回はパスの後ろに `src/requests.ts` を指定します。

```sh
pnpm exec hono request /text src/requests.ts
pnpm exec hono request /health src/requests.ts
```

| 見るところ | `GET /text` | `GET /health` |
| --- | --- | --- |
| HTTPステータス | 200 | 200 |
| `Content-Type` のメディアタイプ | `text/plain` | `application/json` |
| 本文 | `ok` | `{"status":"ok"}` |

どちらもステータスは200です。本文の読み方は `Content-Type` というヘッダーで分かります。`text/plain` ならテキスト、`application/json` ならJSONです。

ここで気をつけたいのが引用符です。テキストの `ok` はそのまま読めますが、JSONで同じ文字列を表すには `"ok"` のように引用符で囲みます。

## リクエストとレスポンス

呼び出し側からアプリへの要求を**リクエスト**、アプリが返す応答を**レスポンス**といいます。`GET /health` を例に、Honoがリクエストを受け取ってからレスポンスを返すまでをたどってみましょう。

```mermaid
flowchart TD
  R["Request<br/>GET /health"] --> A["Hono がメソッドとパスでルートを選ぶ"]
  A --> C["Context をハンドラーに渡す"]
  C --> J["c.json で応答を作る"]
  J --> S["Response<br/>200 と JSON の本文"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class A,C,J primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class S support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class R neutral
```

図の `Request` と `Response` はブラウザの `fetch()` でも使うWeb標準のオブジェクトです。`fetch()` の戻り値を `await` すると `Response` が得られます。Honoのアプリが返す応答も同じ方法で読めます。

### TypeScriptからアプリを呼ぶ

次の内容をサンプルの `src/read.ts` に保存し、`node src/read.ts` で実行します。

```ts:src/read.ts
import app from './requests.ts'

const res = await app.request('/health')
console.log(res.status)
console.log(res.headers.get('content-type'))
console.log(await res.json())
```

```text
200
application/json
{ status: 'ok' }
```

`app.request('/health')` はパスからリクエストを組み立てて、その場でアプリを呼び出します。サーバーの起動もネットワーク接続も不要です。

最初の `await` で `Response` を受け取ると、`res.status` と `res.headers` はすぐに読めます。一方、`res.json()` は本文を最後まで読み取ってから値を返すので、もう一度 `await` が必要です。第9章ではここで表示した値をテストコードで比較します。

:::details 同じ本文をテキストとJSONの両方で読むには

`await res.text()` の直後に同じ `Response` で `await res.json()` を実行しても、2回目は本文を読めません。本文はストリームで、最初の呼び出しですでに読み終えているからです。

両方を比べたいときは、読む前に `res.clone()` で複製します。`src/read.ts` の最後の `console.log(await res.json())` を次の3行に置き換えてください。

```ts
const copy = res.clone()
console.log(await res.text())
console.log(await copy.json())
```

複製すると保持するデータも増えるので、この方法は小さな応答の調査に向いています。確認が済んだら元のコードに戻します。

なお、`res.json()` が読むのはアプリが返した本文です。後で登場する `c.req.json()` は、アプリが受け取ったリクエストの本文を読みます。

:::

## メソッドとパスの判定

`GET /health` にだけ応答する関数をWeb標準のAPIで書くと、メソッドを調べ、URLからパスを取り出して比較する処理が必要です。

```ts
// Web標準APIだけで書いた最小のハンドラー
const handle = async (req: Request): Promise<Response> => {
  const url = new URL(req.url)
  if (req.method === 'GET' && url.pathname === '/health') {
    return Response.json({ status: 'ok' })
  }
  return Response.json({ error: 'Not Found' }, { status: 404 })
}
```

ここにメモの一覧、詳細、作成、削除の分岐を加えていくと、パスを判定する処理とメモを扱う処理が入り交じります。`app.get('/health', handler)` と書けば、メソッドとパスの判定はHonoに任せて、応答を作る処理だけを `handler` に書けます。

すでに `Request` が手元にあれば、`app.fetch(request)` でアプリを呼べます。次の例では完全なURLから `Request` を作って、`app.request('/health')` と同じルートを呼び出します。

```ts
const request = new Request('https://example.com/health')
const response = await app.fetch(request)
console.log(response.status) // 200
```

ここで使うURLはリクエストの宛先を表すデータです。この例で `example.com` への通信は発生しません。

## Contextから応答を作る

ハンドラーの引数 `c` はそのリクエスト専用の `Context` です。受け取った情報は `c.req` で読み取ります。応答を作るときは、JSONなら `c.json()` のように本文の形式や目的に合ったメソッドを選びます。

次の例を試すには `src/requests.ts` の `export default app` の前に試したい行を追加してください。

```ts
app.get('/json', (c) => c.json({ ok: true }, 200))
app.get('/plain', (c) => c.text('plain text', 200))
app.get('/html', (c) => c.html('<h1>Hello</h1>', 200))
app.delete('/memos/:id', (c) => c.body(null, 204))
app.get('/old-path', (c) => c.redirect('/new-path', 301))
app.get('/missing', (c) => c.notFound()) // app.notFound() ハンドラーを呼び出す
```

`c.redirect()` は移動先を `Location` ヘッダーに入れて返します。`app.request()` を使うと、移動先を取得する前のステータスとヘッダーを確認できます。

`c.body(null, 204)` は「処理は成功したが、返す本文はない」という応答です。たとえばメモを削除した後に使えます。

### c.status() と c.header()

ステータスコードは `c.status(201)` で先に指定することもできます。本書では原則として `c.json(data, 201)` のように第2引数に書きます。こうすると第18章のHono RPCで、ステータスごとに応答の型を絞り込めます。

`c.header()` はレスポンスヘッダーを追加し、同名のヘッダーがあれば上書きします。`Set-Cookie` や `Vary` などに値を追記するには、第3引数に `{ append: true }` を渡します。

```ts
app.get('/cached', (c) => {
  c.header('Cache-Control', 'public, max-age=60')
  c.header('Vary', 'Accept-Encoding', { append: true })
  return c.json({ data: 'cached' })
})
```

:::message
v5の `c.json(undefined)` はWeb標準の `Response.json()` と同じように `TypeError` を投げます。関数やSymbolをそのまま渡した場合も同様です。削除後などに本文を返さないなら `c.body(null, 204)` を使えます。

:::

## 練習　`ok` をJSONとして読む

`src/read.ts` のパスだけを `/health` から `/text` に変え、`node src/read.ts` を実行します。最初の行に表示されるステータスと、最後の `res.json()` の結果を確認してください。

:::details 結果と理由

ステータスは200のままですが、`res.json()` は `SyntaxError` になります。返ってきた `ok` にはJSONの文字列に必要な引用符がありません。`await res.text()` に書き換えてもう一度実行すると `ok` を読み取れます。

リクエストが成功していても、呼び出し側が期待した形式で本文を読めるとは限りません。

:::

[HonoのアプリケーションAPI](https://hono.dev/docs/api/hono)・[Contextのレスポンスヘルパー](https://hono.dev/docs/api/context)
