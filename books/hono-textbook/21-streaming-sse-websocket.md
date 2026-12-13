---
title: "新しいメモの追加をブラウザに知らせる"
---

メモの一覧を開いたままのブラウザに「買い物を追加しました」と表示してみましょう。ページを再読み込みせずにサーバーから通知を受け取るために、Server-Sent Events（SSE）を使います。

サンプルは接続時に決まった通知を1件だけ送ります。第16章のデータベースの変更は検出しません。保存処理とつなぐ場合の設計は章の後半で扱います。

## 通知を1件受け取る

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)で次のコマンドを実行し、ブラウザで [http://127.0.0.1:3001/watch](http://127.0.0.1:3001/watch) を開きます。

```sh
pnpm exec tsx src/browser.ts
```

「最新のメモ」の下に「買い物を追加しました」と表示されれば成功です。ページを再読み込みすると、同じ通知をもう一度受け取ります。

ブラウザの開発者ツールでネットワーク欄を開き、もう一度ページを読み込んでください。`/watch` と `/events` の2つのリクエストが見つかります。`/watch` で受け取るのはページのHTML、`/events` で受け取るのは通知です。

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant H as Hono
  B->>H: GET /watch
  H-->>B: HTMLと受信用のスクリプト
  B->>H: GET /events
  H-->>B: text/event-stream
  H-->>B: created（買い物）
  Note over B: 表示を更新して接続を閉じる
```

### 通知の中身を `curl` で調べる

別の端末で次のコマンドを実行します。`-N` は `curl` が出力をため込まずに表示するための指定です。

```sh
curl -N http://127.0.0.1:3001/events
```

```text
event: created
data: {"title":"買い物"}
id: 1

```

1件の通知にはイベント名、データ、イベントのIDがあり、末尾の空行が通知の区切りです。**JSONとして読むのは `data` の中身だけ**です。本文全体を `response.json()` で読もうとすると、先頭の `event:` で失敗します。

## サーバーからイベントを送る

`src/page.tsx` の先頭を見ます。送る内容が変わっても、このルートの書き方は同じです。

```tsx
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

const app = new Hono()
app.get('/events', (c) => streamSSE(c, async (stream) => {
  await stream.writeSSE({
    event: 'created',
    id: '1',
    data: JSON.stringify({ title: '買い物' }),
  })
}))
```

`streamSSE()` がイベントを順に書き出せる応答を用意します。コールバックの中で `writeSSE()` を呼び出し、`await` で書き込みが終わるのを待ちます。今回は1件送るとコールバックが終了し、サーバー側のストリームも閉じます。

同じメモを2回編集した場合、メモのIDだけでは何回目の編集まで通知が届いたかを区別できません。イベントの `id` は何番目の通知かを見分ける値なので、メモのIDと同じでなくても構いません。

## ブラウザでイベントを受け取る

`src/browser.ts` は `/watch` で `src/watch.html` を返します。その中で動くJavaScriptを抜き出します。

```js
  const notice = document.querySelector('#notice')
  const events = new EventSource('/events')
  events.addEventListener('created', (event) => {
    const memo = JSON.parse(event.data)
    notice.textContent = memo.title + 'を追加しました'
    events.close()
  })
  events.onerror = () => {
    notice.textContent = '通知を取得できませんでした'
    events.close()
  }
```

`new EventSource('/events')` で、ページを開いたのと同じサーバーに接続します。サーバーが `event: created` という名前で送った通知は、`addEventListener('created', ...)` で受け取ります。既定の `message` だけを待っていると、画面の表示は変わりません。

`event.data` は文字列なので `JSON.parse()` を使います。タイトルは `textContent` に代入し、文字として画面に表示しています。

### 受信後の再接続

ブラウザの `EventSource` は接続が切れると再接続を試みます。この例ではサーバーが接続のたびに同じ通知を返すので、そのままでは何度も「買い物を追加しました」と届きます。そこで、1件受け取ったら `close()` を呼びます。この練習ではエラー時にも再試行を止めています。

手元で確認が終わったら、起動した端末でCtrl+Cを押してください。サーバーを起動せずに応答の形式だけを確かめるときは、次の方法も使えます。

```sh
pnpm exec hono request /events src/page.tsx
pnpm exec vitest run test/examples.test.ts -t 'SSE'
```

この例は1件で終わるので、テストで `await response.text()` と書いて最後まで読めます。常時接続する実装に変えた場合、同じ方法では読み終わりません。必要なイベントまで読んで接続を閉じるテストに変えます。

## SSEとほかの送信方法

一覧を開くたびに最新のメモが見えればよい画面には、第13章のGETが使えます。開いたままの画面に変化を届けたいときは、何を、どちらから送るのかを考えます。

| 画面でやりたいこと | 選択肢 | 受け取り側が読む単位 |
| --- | --- | --- |
| 長い本文をできたところから表示する | `streamText()` | 連続したテキスト |
| ファイルを少しずつ送りたい | `stream()` | バイト列 |
| 追加と削除の通知を区別して受け取る | `streamSSE()` | 名前の付いたイベント |
| 複数人のカーソル位置を互いに送る | WebSocket | 双方向のメッセージ |

たとえば、テキストを1行ずつ書き出すには、`src/page.tsx` に次のルートを追加します。

```ts
import { streamText } from 'hono/streaming'

app.get('/export', (c) => streamText(c, async (stream) => {
  for (const title of ['買い物', '読書']) {
    if (stream.aborted) break
    await stream.writeln(title)
  }
}))
```

`pnpm exec tsx src/browser.ts` でサーバーを起動し直し、別のターミナルで `curl -N http://127.0.0.1:3001/export` を実行してください。「買い物」と「読書」が1行ずつ表示されます。通信の途中で複数の書き込みがまとまって届くこともあります。

WebSocketに接続を切り替える `upgradeWebSocket` の読み込み元は実行環境によって異なります。Hono v5でWorkersを使う場合は `@hono/cloudflare-workers` を、Node.jsならWebSocketに対応したバージョンの `@hono/node-server` を確認してください。

## メモの保存と通知を組み合わせる

第16章のアプリで「買い物」を保存した直後に、接続中のブラウザへ通知する場合を考えます。

- **誰に届けるか。** 購読を始める人を認証し、その人が読めるメモだけを通知します。ブラウザ標準の `EventSource` には任意の `Authorization` ヘッダーを渡すオプションがありません。第14章のBearer認証を使うなら、`fetch` でストリームを読む方法などを検討します。
- **いつ届けるか。** 保存が成功してから通知します。書き込みを担当したプロセスと接続を持つプロセスが別なら、変更を両者の間で伝える仕組みも必要です。
- **切断したらどうするか。** `stream.onAbort()` などで使わなくなった購読を解除します。再接続後に取りこぼしが問題になるなら、前のイベントIDから続きを取得するか、一覧を取り直します。

いったんストリームの送信を始めると、送信済みのステータス200を `app.onError()` で500に変えることはできません。認証や入力の検証は送信前に済ませます。

### 練習　通知を「削除しました」に変える

`created` を `deleted` に変更して、画面の文言も合わせてください。サーバーを再起動した後に、`/events` には新しい名前が出ているのに表示が変わらない場合、どこを調べますか。

:::details 解答

`src/page.tsx` の `event` と、`src/watch.html` の `addEventListener` の第1引数を見比べます。名前をそろえたら、表示用の文言も変更します。通知そのものと画面への反映は別の処理なので、先に `curl` で届いた内容を確かめると切り分けられます。

試した後はサーバーを止め、両ファイルのイベント名を `created` に、表示を「追加しました」に戻します。`pnpm exec vitest run test/examples.test.ts -t 'SSE'` で送信側を再確認できます。

:::

[Honoのストリーミング処理](https://hono.dev/docs/helpers/streaming)・[WebSocketと実行環境](https://hono.dev/docs/helpers/websocket)・[ブラウザでのSSEの使い方](https://developer.mozilla.org/ja/docs/Web/API/Server-sent_events/Using_server-sent_events)
