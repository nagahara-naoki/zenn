---
title: "Streaming・SSE・WebSocketの実装"
---

通常の REST API は「すべての処理が終わってから1回だけレスポンスを返す」モデルです。しかし生成 AI（LLM）のトークン逐次表示、バッチ処理の進捗通知、リアルタイムチャット、大きなファイルのダウンロードでは、完了を待たずにデータを流し続ける仕組みが必要になります。

ここでは Hono 標準の `hono/streaming`（`stream()`・`streamText()`・`streamSSE()`）の全主要 API、ブラウザとの SSE 再接続設計、v5 アダプター経由の `upgradeWebSocket()`、そして運用上の注意点までを体系的に学びます。

## 3つのリアルタイム通信の選定基準

要件に対して過剰に複雑なプロトコルを選ぶと、スケーリングや接続管理のコストが一気に跳ね上がります。まずは次の基準で最も単純な方式を選びます。

| 方式 | 通信方向 | プロトコル | 主な用途 | Hono の実装 API |
|---|---|---|---|---|
| Streaming | サーバー → クライアント | HTTP | 大容量ファイル転送、テキストの逐次出力 | `stream()` / `streamText()` |
| SSE | サーバー → クライアント | HTTP (`text/event-stream`) | 進捗通知、ダッシュボード更新、LLM ストリーム | `streamSSE()` |
| WebSocket | 双方向（常時接続） | `ws://` / `wss://` | チャット、共同編集、リアルタイムゲーム | 各 `@hono/*` の `upgradeWebSocket()` |

サーバーからクライアントへの一方向配信だけで済むなら、通常の HTTP としてプロキシや CDN を通りやすく自動再接続も標準装備された **SSE** を第一候補にします。

## hono/streamingのAPI詳解（stream・streamText）

`hono/streaming` には用途別に3つの関数が用意されています。

- `stream(c, cb, onError?)`：バイナリ（`Uint8Array`）や外部 `ReadableStream` のパイプ（`stream.pipe()`）まで自由に制御する汎用ストリーミング。
- `streamText(c, cb, onError?)`：`Content-Type: text/plain; charset=UTF-8` と `X-Content-Type-Options: nosniff` を自動付与するテキスト専用ストリーミング。
- `streamSSE(c, cb, onError?)`：`Content-Type: text/event-stream` と `Cache-Control: no-cache` を自動付与する SSE 専用ヘルパー。

コールバックへ渡される `stream` オブジェクトには次のメソッドがあります。

| メソッド | 役割 |
|---|---|
| `await stream.write(chunk)` | 文字列または `Uint8Array` を1チャンク書き込む |
| `await stream.writeln(str)` | 末尾に改行を付けて書き込む（`streamText` で便利） |
| `await stream.pipe(readable)` | 別の `ReadableStream`（R2 オブジェクトや外部 `fetch` ボディなど）をそのまま流す |
| `await stream.sleep(ms)` | 指定ミリ秒だけ非同期待機する |
| `stream.onAbort(fn)` | クライアントが接続を切断したときに呼ばれる後処理を登録する |

```ts
import { Hono } from 'hono';
import { streamText } from 'hono/streaming';

const app = new Hono();

app.get('/stream', (c) => {
  return streamText(
    c,
    async (stream) => {
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });

      for (const word of ['Hono', 'v5', 'Streaming']) {
        if (aborted) break;
        await stream.writeln(word);
        await stream.sleep(300);
      }
    },
    async (err, stream) => {
      console.error('Stream error:', err);
      await stream.writeln('エラーが発生しました');
    },
  );
});
```

ストリーミングはレスポンスヘッダー（`200 OK`）を送信し始めた後に処理が進むため、途中で例外が起きても通常の `app.onError()` で `500` ステータスへ書き換えることはできません。第3引数の `onError` コールバックでログ記録と安全な終了処理を行うのが重要なポイントです。

## SSE（Server-Sent Events）の仕組みとstreamSSE()

SSE はイベントごとに `id`・`event`・`data`・`retry` のフィールドをテキスト形式で送る Web 標準プロトコルです。ブラウザ側の `EventSource` API は接続が切れたときに自動再接続し、最後に受け取ったイベント ID を `Last-Event-ID` ヘッダーでサーバーへ伝えてくれます。

```mermaid
sequenceDiagram
  participant Client as Browser (EventSource)
  participant Hono as GET /events (streamSSE)

  Client->>Hono: HTTP GET (Accept: text/event-stream)
  Hono-->>Client: 200 OK (接続を維持)
  loop イベント発生ごとに送信
    Hono-->>Client: id: 1 / event: progress / data: {"step":1}
    Hono-->>Client: id: 2 / event: progress / data: {"step":2}
  end
  Note over Client,Hono: 切断時は stream.onAbort() が発火。<br/>再接続時は Last-Event-ID ヘッダーで途中再開できる
```

```ts
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

const app = new Hono();

app.get('/events', (c) => {
  const lastId = Number(c.req.header('Last-Event-ID') ?? '0');

  return streamSSE(c, async (stream) => {
    let aborted = false;
    stream.onAbort(() => {
      aborted = true;
    });

    for (let step = lastId + 1; step <= 3 && !aborted; step++) {
      await stream.writeSSE({
        id: String(step),
        event: 'progress',
        data: JSON.stringify({ step, total: 3 }),
        retry: 3000, // 切断時の再接続待ち時間（ミリ秒）
      });
      await stream.sleep(500);
    }
  });
});
```

ブラウザ側からは数行で購読できます。

```ts
const es = new EventSource('/events');
es.addEventListener('progress', (ev) => {
  const payload = JSON.parse(ev.data);
  console.log(payload.step);
});
```

## WebSocketとupgradeWebSocket()

チャットや共同編集のようにクライアントからもサーバーからも任意のタイミングでメッセージを送り合いたい場合は WebSocket を使います。Hono は統一された `upgradeWebSocket()` インターフェースを提供しており、**Hono v5 ではランタイム別の `@hono/*` パッケージ** からインポートします。

| ランタイム | Hono v5 のインポート元 |
|---|---|
| Cloudflare Workers | `@hono/cloudflare-workers` |
| Node.js | `@hono/node-ws`（`createNodeWebSocket({ app })`） |
| Bun | `@hono/bun` |
| Deno | `@hono/deno` |

ハンドラーでは4つのライフサイクルコールバック（`onOpen`・`onMessage`・`onClose`・`onError`）を返します。

```ts
import { Hono } from 'hono';
import { upgradeWebSocket } from '@hono/cloudflare-workers';

const app = new Hono();

app.get(
  '/ws',
  upgradeWebSocket((c) => ({
    onOpen(_event, ws) {
      ws.send(JSON.stringify({ type: 'welcome', path: c.req.path }));
    },
    onMessage(event, ws) {
      ws.send(JSON.stringify({ type: 'echo', data: String(event.data) }));
    },
    onClose() {
      console.log('WebSocket closed');
    },
    onError(event) {
      console.error('WebSocket error:', event);
    },
  })),
);
```

### Cloudflare Workersでの注意点（Durable Objects）

単体の Worker 関数はステートレスなため、複数の接続クライアント同士でメッセージを一斉配信（ブロードキャスト）するチャットルームなどを作る場合は、Durable Objects（WebSocket Hibernation API）と組み合わせます。Hono 側で認証やルーティングを行い、チャット部屋ごとの Durable Object へ接続を委譲するのが Cloudflare 環境の王道構成です。

## リアルタイム配信の運用チェックポイント

- クライアント切断の後始末を必ず書く：`stream.onAbort()` や `onClose` でタイマー解除・外部ストリームの `cancel()` を行わないとリソースリークにつながる。
- リバースプロキシのバッファリングに注意する：Nginx 等を前段に置く場合は `X-Accel-Buffering: no` を付けないとチャンクが溜め込まれてリアルタイムに届かない。
- 認証トークンの渡し方を設計する：ブラウザの標準 `EventSource` と `WebSocket` はカスタム `Authorization` ヘッダーを送れないため、`HttpOnly` Cookie 認証や短命なワンタイムチケットで認証する。

次章からは UI 描画の世界に入り、React を導入せずに型安全な HTML をサーバーサイドレンダリングできる Hono JSX（SSR）の API を詳しく学びます。
