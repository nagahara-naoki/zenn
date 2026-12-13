---
title: "WorkersとNode.jsで同じルートを動かす"
---

第1章ではCLIから `GET /health` を呼び出しました。今度は同じ `src/index.ts` をNode.jsのHTTPサーバーとローカルのCloudflare Workersで動かし、ステータス、`Content-Type`、本文の3つを比べます。

このルートはデータベースを使いません。章の後半では第16章のようにD1を使うアプリをNode.jsで動かす場合も考えます。

## Node.jsのHTTPサーバーを起動する

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)で、`src/index.ts` を次の状態に戻してください。試しに `'ready'` と書き換えていたら `'ok'` に戻します。

```ts:src/index.ts
import { Hono } from 'hono'

const app = new Hono()
app.get('/health', (c) => c.json({ status: 'ok' }))

export default app
```

サーバーを起動するコードは別のファイルに置いてあります。

```ts:src/node.ts
import { serve } from '@hono/node-server'
import app from './index.ts'

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 3000 })
```

`serve()` は接続を待ち受け、受け取ったリクエストを `app.fetch` に渡します。`127.0.0.1` を指定しているので、このマシンからだけアクセスできます。

第1章と同じNode.js 24で次のコマンドを実行します。

```sh
node src/node.ts
```

起動メッセージが出なくても、このターミナルはそのままにしてください。もう一つターミナルを開いて、次のコマンドを実行します。

```sh
curl -i http://127.0.0.1:3000/health
```

```text
HTTP/1.1 200 OK
Content-Type: application/json
…

{"status":"ok"}
```

`curl -i` では、HTTPのステータス行、ヘッダー、空行、本文の順に表示されます。上の例では日付など一部のヘッダーを省きました。空行の後にあるJSONが第1章のCLIで `data.body` に入っていた本文です。

ブラウザでも同じURLを開けば本文を読めます。確認が済んだら最初のターミナルでCtrl+Cを押し、サーバーを終了します。

### 接続できない場合

| 手元の症状 | 次に試すこと |
| --- | --- |
| `EADDRINUSE` と出て起動しない | `port` を3002など未使用の番号に変更し、URLの番号も合わせる |
| 接続を拒否される | 起動した端末にエラーが出ていないか確認する |
| HTTPの404が返る | サーバーからは応答がある。アクセス先のパスと起動したアプリを確認する |
| `.ts` を読み込めない | `node --version` と、サンプルの `package.json` の `type` を確認する |

Hono v5本体のNode.js要件は22.12以上ですが、この起動例はNode.jsがTypeScriptを直接読み込める環境も前提にしています。また、JSXを含む `.tsx` には変換が必要です。第21章ではそのために `tsx` を使います。

## Workersで同じルートをテストする

Workersでリクエストを受け付けるのは実行環境です。標準の `fetch` で受け取るだけなら、第1章の `export default app` を利用できます。アプリの中でポートを開く処理は書きません。

第12章と同じテスト環境を使い、`workers/health.test.ts` だけを実行します。初回は `pnpm types` で型を生成しておきます。

```sh
pnpm types
pnpm workers workers/health.test.ts
```

```ts:workers/health.test.ts
import { expect, it } from 'vitest'
import app from '../src/index.ts'

it('Workersでも同じヘルスチェックを使える', async () => {
  const response = await app.fetch(new Request('https://example.test/health'))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(await response.json()).toEqual({ status: 'ok' })
})
```

`https://example.test` は `Request` のURLを組み立てるために使います。外部サイトとの通信は発生しません。Workersの実行環境から同じ `app.fetch` を呼び出し、ステータス、`Content-Type`、本文を確認しています。

このテストに合格しても、インターネットからアクセスできるURLは発行されません。ルートの動作と、デプロイした環境のドメインや設定は別に確認します。

## `app.fetch` とアダプターの役割

```mermaid
flowchart TD
  node["Node.jsのHTTPサーバー"] --> adapter["@hono/node-server"]
  adapter --> app["app.fetch"]
  worker["Workersの実行環境"] --> app
  app --> route["GET /health"]
  route --> res["200 と JSON"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class app,route primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class res support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class node,worker,adapter neutral
```

`app.fetch` が受け取るのはWeb標準の `Request` です。ルートから返した `Response` は、Node.jsではアダプターを経由してHTTPの応答に変換されます。実行環境とアプリの間で呼び出し方や形式を合わせるのがアダプターの役割です。

### v5で必要なパッケージ

v4で `hono/<実行環境名>` から読み込んでいた機能の多くは、v5で個別のパッケージに移りました。使っている機能から移行先を選びます。

| 必要な機能 | 読み込むパッケージ |
| --- | --- |
| Workersで通常の `fetch` を処理する | この例では `hono` だけで足りる |
| Workers固有のWebSocket処理 | `@hono/cloudflare-workers` |
| Bun向けに静的ファイルを配信する | `@hono/bun` |
| AWS Lambdaのイベントを受け取る | `@hono/aws-lambda` |
| Node.jsでHTTPサーバーを起動する | v4でも使われていた `@hono/node-server` |

`hono/adapter` の `env(c)` と `getRuntimeKey()` は引き続きHono本体から使えます。たとえば、実行環境に応じて表示名だけを変えるときは、次のように設定を読み取れます。`src/index.ts` で試す場合は、`app` を作った後に追加してください。

```ts
import { env, getRuntimeKey } from 'hono/adapter'

app.get('/info', (c) => {
  const { DISPLAY_NAME } = env<{ DISPLAY_NAME?: string }>(c)
  return c.json({
    name: DISPLAY_NAME ?? 'メモ',
    runtime: getRuntimeKey(),
  })
})
```

`DISPLAY_NAME=読書 pnpm exec hono request /info` を実行し、`name` が変わるか確かめます。ここで公開しているのは表示用の値だけです。設定全体をJSONにしてしまうと、公開するつもりのない値までレスポンスに入りかねません。

## D1を使うアプリの移行

第12章で使った `c.env.DB` はSQLを実行できるオブジェクトです。Node.jsの環境変数に `DB` という名前で文字列を設定しても `prepare()` は呼べません。移行時には、同じ名前の設定が実行時にどんな値や機能を提供するかまで調べます。

| 第16章の処理 | Node.jsでも使う場合 |
| --- | --- |
| タイトルの検証 | `src/validation.ts` のスキーマを共有できる |
| 1件多く取得して続きを判定する | `src/service.ts` が扱う配列の順序を合わせる |
| `c.env.DB.prepare()` で検索する | 接続先のデータベース用に `MemoRepository` を実装する |
| テストでD1を初期化する | 移行先にも同じ制約とテスト用データを用意する |

### 練習　移行後のメモAPIの確認

`GET /health` が成功し、メモの作成でも201が返りました。第16章と同じアプリとして使えるか確かめるために、次は何を試しますか。

:::details 解答

作成直後に別のリクエストで読み直し、再起動後にも読めるか確認します。次に、別の利用者でそのメモを読み書きできないことを試します。データベースを変更したなら、同名の制約と、作成日時が同じメモの順番も確認します。ヘルスチェックだけでは、保存先と権限の違いは見つかりません。

:::

[Node.jsでの起動方法](https://hono.dev/docs/getting-started/nodejs)・[v5のアダプター移行表](https://hono.dev/docs/guides/migrating-to-v5)
