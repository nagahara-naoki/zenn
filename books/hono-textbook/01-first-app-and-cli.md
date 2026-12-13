---
title: "Honoで最初のJSONを返す"
---

HonoとTypeScriptで、メモを保存して後から読み返せるAPIを作りましょう。

まずは、アプリが動いているかを確かめるための短いプログラムを書きます。`GET /health` を送ると、`{"status":"ok"}` というJSONが返ります。

```ts:src/index.ts
import { Hono } from 'hono'

const app = new Hono()
app.get('/health', (c) => c.json({ status: 'ok' }))

export default app
```

HonoはHTTPリクエストを受け取って応答を返すためのWebフレームワークです。上の例で使った `app.get()` の1行が、どのURLにどんな応答を返すかを決めています。

`c` や `export default` の意味は後で説明します。先にプログラムを動かして、`'ok'` がどこに表示されるか確かめてみましょう。

## 実行環境の準備

TypeScriptの関数やオブジェクト、型注釈、`async` と `await` が読める方を想定しています。HTTPやSQL、認証の仕組みは使う場面で説明します。前半はCloudflareのアカウントもデータベースも不要です。

本書のサンプルはNode.js 24.22.3、pnpm 11.15.1、Hono 5.0.1で動作を確認しました。macOSやLinuxのターミナルで、次のコマンドを実行してバージョンを確認します。

```sh
node --version
pnpm --version
```

:::details Node.jsのバージョンを選ぶときは

Hono v5はESモジュール（ESM）で配布されています。Node.jsでHono本体を使うには22.12以上が必要です。開発ツールにはそれぞれ動作要件があるため、最後まで試す方には本書で使った環境をお勧めします。

:::

### サンプルを実行する

[サンプル一式](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5)を含むリポジトリをダウンロードして展開します。展開したフォルダーで次の3行を順に実行してください。

```sh
cd examples/hono-v5
pnpm install --frozen-lockfile
pnpm exec hono request /health
```

最後の行で使ったHono CLIは、ターミナルからアプリを呼び出せるツールです。開発サーバーを起動しなくても、これだけで `src/index.ts` のアプリにリクエストを送れます。

この先もコマンドは `examples/hono-v5` で実行します。本文のコードは一部を抜き出したものもあるので、実行するときはサンプルのファイル全体を使ってください。

:::details 最初の例だけを空のディレクトリで試す

まず次のコマンドでプロジェクトを作ります。

```sh
mkdir first-hono
cd first-hono
pnpm init
pnpm add hono@5.0.1
pnpm add -D @hono/cli@1.0.0
mkdir src
```

`package.json` のトップレベルに `"type": "module"` を設定し、冒頭のコードを `src/index.ts` に保存します。`pnpm exec hono request /health` を実行すると同じ応答が返ります。

後の章でファイル名を指定するコマンドを試すときは、サンプル一式のある `examples/hono-v5` に移ってください。

:::

## 2つの `status` の違い

CLIの出力から `data` を探してみましょう。中には `status`、`headers`、`body` があります。

```json
{
  "ok": true,
  "data": {
    "status": 200,
    "headers": { "content-type": "application/json" },
    "body": { "status": "ok" }
  }
}
```

アプリが返したJSONは **`data.body` の中身** です。`body` の中に、冒頭のプログラムで指定した `"ok"` があります。

もう一つの `status` は `data` の直下にあります。こちらの `200` はリクエストが成功したことを示すHTTPのステータスコードです。

試しに `src/index.ts` の `'ok'` を `'ready'` に書き換えて、もう一度 `pnpm exec hono request /health` を実行してください。

`data.body.status` は `"ready"` に変わりますが、`data.status` は `200` のままです。後でこのルートをテストするので、確認が済んだら `'ok'` に戻しておきましょう。

### `app.get` の読み方

`new Hono()` でアプリを作り、`app.get()` で「`GET /health` が届いたらこの関数を呼ぶ」と登録します。この対応を**ルート**、呼び出す関数を**ハンドラー**といいます。

登録した時点では、まだJSONは返りません。リクエストが届くと、Honoがそのリクエスト専用の `Context` を用意し、ハンドラーの引数 `c` に渡します。ここで初めて `c.json()` が実行され、渡したオブジェクトが応答の本文になります。

最後の `export default app` は、CLIなどがこのファイルを読み込むときに使うアプリを指定しています。

### 404が返ってきたら

`health` から `l` を1文字抜いて `pnpm exec hono request /heath` を実行すると、今度は404が返ります。アプリは起動していますが、`GET /heath` に対応するルートがありません。

登録済みのルートは次のコマンドで調べられます。

```sh
pnpm exec hono routes
```

一覧の `GET /health` と、送ったリクエストのメソッドとパスを見比べてください。コマンド自体が見つからない場合は、`examples/hono-v5` に移動して依存パッケージをインストールしたか確認しましょう。

## メモAPIができるまで

最初の区切りは第9章の実習です。自分で作ったメモを削除し、その後は読めないことをテストします。

第16章までにメモの保存先をデータベースに変え、入力の検証や認証を複数のルートで共有できるようにします。仕上げの実習では、別の人が自分のメモを読めないことを確かめます。

| 読みたい内容 | 到達点 |
| --- | --- |
| 第1〜4章　最初のリクエスト | URLの違いで、呼ばれる処理と受け取る値がどう変わるか説明できる |
| 第5〜9章　メモAPIの基本 | メモを作成・編集・削除し、削除後には読めないことをテストする |
| 第10〜16章　保存と利用者の区別 | データベースに保存し、2人のメモが混ざらないことを確認する |
| 第17〜20章　APIの連携 | ハンドラーの書き方、型の共有、OpenAPI、実行環境を比較する |
| 第21〜24章　画面とツール | 通知を受け取り、HTMLを返し、画面とAPIを確認する |
| 第25・26章　付録 | v4からの移行手順や、使いたいAPIを引く |

サンプルは章ごとにファイルが分かれているので、前の章で編集したファイルを引き継ぐ必要はありません。第9章と第16章の実習には、作業用のファイルと解答を用意しました。

第17章以降は興味のある章から読めます。v5の実験的な機能を試すなら、第17章の `defineHandler()` と第23章のSignalsへ進んでください。CLIで変更前後の応答を比べる方法は第24章、v4からの移行手順は第25章にあります。

次の章では `GET /health` と、同じ `ok` をテキストで返すルートを比べます。

[Hono v5のリリースノート](https://github.com/honojs/hono/releases/tag/v5.0.0)・[Hono CLIの使い方](https://hono.dev/docs/agents/cli)
