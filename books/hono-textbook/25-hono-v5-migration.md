---
title: "v4のアプリをv5へ移行する"
---

v4のアプリをv5に移す前に、**利用者が今受け取っている応答**を記録しておきましょう。ビルドに成功しても、以前の署名付きCookieでログインできなかったり、同じURLで別のルートが呼ばれたりすることがあります。

第1章から読み直す必要はありません。移行の手順に沿って、型チェックで分かる変更とリクエストを送って初めて分かる変更を順に確かめます。

既存のアプリに手を加える前に試したい方は、[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)の `examples/hono-v5` で次を実行してください。

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run test/migration.test.ts
```

このテストで確認するのは、サンプルで使うHono 5.0.1の動作です。手元のv4アプリは変更しません。

## 1. v4のリクエストと応答を記録する

v4を使っている環境で、Node.jsとHonoのバージョン、ロックファイル、テスト結果を確認します。pnpmを使っている場合の例です。

```sh
node --version
pnpm list hono
pnpm exec tsc --noEmit
```

次にアプリの利用者がよく行う操作を選び、成功と失敗を対にします。メモAPIなら、次の4組から始められます。

| 操作 | 残す例 | 見比べるもの |
| --- | --- | --- |
| 一覧 | `GET /memos` と `GET /memos?q=` | 未指定と空文字の扱い |
| 作成 | 正しいJSONと、途中で切れたJSON | 201と400、エラー本文 |
| 削除 | 削除直後と、同じIDの再取得 | 204の本文が空か、再取得が404か |
| ログイン状態の継続 | v4で発行したテスト用Cookieと、Cookieなし | 移行後に再発行が必要か |

リクエストの例は `app.request()` を使ったテストや、第24章の `batch` に残せます。動的なIDは作成時の応答から取り出してください。特定のIDを記録したまま別の環境へ持っていくと、データが存在しないために移行とは無関係の404が返ることがあります。

## 2. 実行環境と読み込み元を確認する

### Node.jsとTypeScript

v5ではCommonJS向けのビルドがなくなり、HonoはESモジュールで配布されます。Node.jsで使うには22.12以上が必要です。テスト、ビルド、本番の各環境で実際のバージョンを調べてください。

この範囲ではNode.js自体が `require()` でESモジュールを読み込めるので、`require('hono')` があるだけでアプリが動かなくなるとは限りません。

`hono/cookie` などの読み込みが失敗する場合は、TypeScriptの `moduleResolution` も確認します。従来の `node`（`node10`）はこの形式のサブパスを解決できません。バンドラーを使う本書の設定は次のとおりです。

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true
  }
}
```

Node.jsが直接モジュールを読み込む構成なら、プロジェクトに合わせて `NodeNext` や `Node16` と対応する `module` を選びます。設定を変更したら、型チェックと実際の起動を両方試します。

### 実行環境ごとのアダプター

一部の環境に固有の処理がHono本体から分かれました。使っている機能に対応したパッケージを追加し、`import` を変更します。

| v4で使っていたパス | v5のパッケージ |
| --- | --- |
| `hono/cloudflare-workers` | `@hono/cloudflare-workers` |
| `hono/bun`、`hono/deno` | `@hono/bun`、`@hono/deno` |
| `hono/aws-lambda`、`hono/lambda-edge` | `@hono/aws-lambda`、`@hono/lambda-edge` |
| `hono/vercel`、`hono/netlify` | `@hono/vercel`、`@hono/netlify` |
| `hono/service-worker` | `@hono/service-worker` |

`hono/cloudflare-pages` に直接対応する移行先はありません。Workersと静的アセットを使う構成を検討してください。

一方、`hono/adapter` の `env()` と `getRuntimeKey()` はHono本体に残っています。第20章のようにWorkersで `export default app` を使うだけなら、表のパッケージを追加する必要はありません。

既存のミドルウェアやアダプターが移行先のバージョンに対応しているか確かめてから、Hono本体を更新します。対象プロジェクトでv5の範囲を指定するには `pnpm add hono@5` を実行します。`pnpm list hono` でインストールされたバージョンを確認し、ロックファイルの差分を残します。

## 3. TypeScriptのエラーを直す

### `c.req.json()` の戻り値

v4のコードに次のような読み方があったとします。

```ts
const body = await c.req.json()
const title = body.title
```

v5で型引数を省いた場合、戻り値の型は `Promise<unknown>` です。JSONには文字列や `null` もあるので、`await` しただけでは `title` を読めるか分かりません。上の例では2行目が型エラーになります。

第6章の `validateTitle` を使うと、検証した値から `title` を取り出せます。

```ts
app.post('/memos', validateTitle, (c) => {
  const { title } = c.req.valid('json')
  return c.json({ title }, 201)
})
```

`c.req.json<{ title: string }>()` と指定することもできますが、それだけでは実際に届いた値を検査できません。外部からの入力を扱う場所では数字や空文字を送るテストも残します。

### 引数なしの `query()` と `queries()`

`c.req.query()` からキーを取り出すと `string | undefined`、`c.req.queries()` からなら `string[] | undefined` になります。

```ts
const { q } = c.req.query()
const { tag } = c.req.queries()
const keyword = q ?? ''
const tags = tag ?? []
```

この例は「検索語なし」と「空の検索語」を同じ扱いにしています。両者を区別する場合は先に `q === undefined` を調べます。第4章の3通りのURLで確認できます。

### JSXの属性と `SignalLike`

`JSX.IntrinsicElements` の属性には `SignalLike` も渡せるようになりました。たとえば `props.href` に `startsWith()` を使う場所では、先に `typeof props.href === 'string'` で確かめます。Signalの現在値を使いたい場合は、どこで値を読むと表示が更新されるかも第23章で確認してください。

### v5で削除されたAPI

| v4の書き方 | 移行先 |
| --- | --- |
| `app.mount('/x', fn)` | `hono/mount` から `mount` を読み、`app.all('/x/*', mount(fn))` |
| `app.fire()` | `@hono/service-worker` の `fire(app)` |
| `c.req.matchedRoutes`、`c.req.routePath` | `hono/route` の `matchedRoutes(c)`、`routePath(c)` |
| `getColorEnabledAsync()` | `hono/utils/color` の `getColorEnabled()`。Workersではバインディングを渡す |
| `bearerAuth` の `invalidTokenMessage` | `invalidToken` の `message` に指定 |
| `toSSG()` に直接渡していたフック | `plugins` に渡す。200以外を除く従来の動作が必要なら `defaultPlugin()` も加える |

この表はよく使うものの抜粋です。ほかの削除項目と型の変更は[公式の移行ガイド](https://hono.dev/docs/guides/migrating-to-v5)でも確認できます。

## 4. リクエストを送って動作を確かめる

### 空の本文とJSONの `null`

v5で `c.json(undefined)` を呼ぶと `TypeError` が発生します。本文を返さない場合は `c.body(null, 204)` を使います。一方、`c.json(null)` には `null` という4文字の本文があります。ビルドが成功したら、両者の違いをテストで確認しましょう。

```ts
it('空の応答とJSONのnullを区別する', async () => {
  const app = new Hono()
  app.get('/empty', (c) => c.body(null, 204))
  app.get('/value', (c) => c.json(null))
  const empty = await app.request('/empty')
  expect(empty.status).toBe(204)
  expect(await empty.text()).toBe('')
  const value = await app.request('/value')
  expect(value.status).toBe(200)
  expect(await value.text()).toBe('null')
})
```

### `Error` 以外の値を投げた場合

文字列やオブジェクトを `throw` したとき、v5では `Error` に包まれて `onError` へ渡ります。元の値は `err.cause` に入ります。`app.fetch()` の外側の `catch` で処理していた場合は、どこで記録し、どこで応答を作るのか見直します。例外の中身には利用者の入力が含まれることもあるので、そのまま本文に出さないようにします。

### 署名付きCookieの再発行

v5ではCookieの値に加えて名前も署名に含めます。同じ秘密鍵を使っていても、v4で署名したCookieはv5で検証に失敗します。

検証できなかった値はCookieがない場合と同様に扱います。テスト用の利用者で再ログインなどの本人確認を済ませ、新しいCookieを発行し、次のリクエストが成功するところまで確かめます。

サンプルにはHono 4.13.24で発行した表示設定用のCookieを使うテストがあります。認証の情報を使わずに、同じ鍵で検証結果が変わることを試せます。

```sh
pnpm exec vitest run test/migration.test.ts -t '表示設定'
```

| 送ったCookie | 読み取る側のHono | 結果 |
| --- | --- | --- |
| v4で署名した `theme=green` | 4.13.24 | `green` と読める |
| 同じCookie | 5.0.1 | `getSignedCookie()` が `false` を返す |
| v5で再設定した `theme=blue` | 5.0.1 | `blue` と読める |

2行目で以前の `green` を使い回さず、アプリ側の既定色 `blue` を設定して次のリクエストへ渡します。失敗時に既定色を選べるのは表示設定だからです。ログイン状態であれば、本人を確認する手順に戻します。

第14章のサンプルが使うのは `Authorization` ヘッダーのJWTです。署名付きCookieを利用していないアプリで、この変更のためにJWTを一斉に発行し直す必要はありません。

### ワイルドカードが一致する範囲

v5ではルーター間でワイルドカードの扱いがそろいました。たとえば次のように、同じ `*` でも置く場所によって一致の範囲が違います。

| 登録したルート | 一致する例 | 一致しない例 |
| --- | --- | --- |
| `/x*/y` | `/x/y`、`/xz/y` | `/x/z/y` |
| `/wild/*/card` | `/wild/a/card` | `/wild//card` |

`/x*y` のように区切りの途中にある `*` はワイルドカードになりません。`/files/*/:name?` のようにワイルドカードの直後に省略可能なパラメーターを置く形式もサポートされません。実際に許可したいパスを書き出し、認証のミドルウェアを通るかも確認してください。

### `c.req.json()` で同じ本文を2回読む場合

v5はリクエストの本文をテキストまたはバイト列として再利用します。では、同じ本文を2回解析すると、返ってくるオブジェクトの参照も同じになるでしょうか。

```ts
it('本文の再利用とJSONオブジェクトの参照を区別する', async () => {
  const app = new Hono().post('/', async (c) => {
    const first = await c.req.json()
    const second = await c.req.json()
    return c.json({ same: first === second, first, second })
  })
  const res = await app.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"読書"}',
  })
  expect(await res.json()).toEqual({
    same: false, first: { title: '読書' }, second: { title: '読書' },
  })
})
```

公式移行ガイドには、`c.req.json()` が毎回同じオブジェクトを返すという説明があります。一方、[5.0.1の実装](https://github.com/honojs/hono/blob/v5.0.1/src/request.ts)と[5.0.2の実装](https://github.com/honojs/hono/blob/v5.0.2/src/request.ts)では、呼び出すたびに本文を `JSON.parse()` します。両方のバージョンで上のようにオブジェクトを2回読み、`first === second` が `false` になることを確認しました。

ここで確認したのは上の2つのバージョンでの動作です。最初に読んだオブジェクトを書き換えたときに、次の `json()` でも変更後の値が返ることを前提にしないでください。検証して整えた値は `c.req.valid()` や第5章の `c.set()` で次の処理に渡せます。

## 5. v5で利用者の操作を再現する

第1節のリクエストを、更新した依存関係で再実行します。`hono diff` は変更前後で `node_modules` を共有するため、それだけではv4とv5の違いを比較できません。更新前に記録した結果と照合してください。

パッチごとにも違いがあります。[5.0.1](https://github.com/honojs/hono/releases/tag/v5.0.1)ではNodeNextでミドルウェアの型拡張を解決する処理などが修正されました。[5.0.2](https://github.com/honojs/hono/releases/tag/v5.0.2)では、すべてのルーターが `__proto__` というパラメーター名を拒否します。`hono/tiny` で名前付きグループを含む正規表現を使っている場合などは、アプリの起動も確認します。

移行後の応答がそろったら、必要な機能を一つずつ試せます。入力と出力を一緒に検証する `defineHandler()` は第17章、ブラウザで使うSignalsは第23章です。いずれも実験的な機能で、既存のルートをv5で動かすための必須作業には含まれません。
