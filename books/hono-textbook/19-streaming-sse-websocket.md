---
title: "Streaming・SSE・WebSocketの実装"
---

通常の REST API は「1リクエスト・1レスポンス」で完結しますが、LLM のトークン逐次表示や進捗通知、チャット機能では接続を保ったままデータを流し続ける必要があります。Hono 標準の `hono/streaming` と WebSocket ヘルパーで、それぞれの最小実装を確認します。

## 3つのリアルタイム通信の使い分け

要件に対して最もシンプルな仕組みを選ぶと、運用負荷を抑えられます。

| 方式 | 通信方向 | 主な用途 | Hono の実装手段 |
|---|---|---|---|
| Streaming（`streamText`） | サーバー → クライアント | テキストの逐次出力、大きなファイル転送 | `hono/streaming` |
| SSE（`streamSSE`） | サーバー → クライアント | 通知、進捗イベント、LLM ストリーム | `hono/streaming` |
| WebSocket | 双方向 | チャット、共同編集、リアルタイムゲーム | `@hono/*` 各ランタイムの `upgradeWebSocket` |

サーバーからクライアントへの一方向通知であれば、再接続やプロキシ通過性に優れた **SSE（Server-Sent Events）** を第一候補にします。

## SSEによるイベント配信（streamSSE）

SSE は `Content-Type: text/event-stream` の HTTP レスポンスとして、`id`・`event`・`data` の組を逐次送信します。

```mermaid
sequenceDiagram
  participant Client as Browser (EventSource)
  participant Hono as GET /events (streamSSE)

  Client->>Hono: HTTP GET (Accept: text/event-stream)
  Hono-->>Client: 200 OK (接続を維持)
  loop 進捗ごとに送信
    Hono-->>Client: event: progress / data: {"step":1}
    Hono-->>Client: event: progress / data: {"step":2}
  end
  Note over Client,Hono: クライアント切断時は stream.onAbort() が呼ばれる
```

```ts
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

const app = new Hono();

app.get('/events', (c) => {
  return streamSSE(c, async (stream) => {
    let aborted = false;
    stream.onAbort(() => {
      aborted = true;
    });

    for (let step = 1; step <= 3 && !aborted; step++) {
      await stream.writeSSE({
        id: String(step),
        event: 'progress',
        data: JSON.stringify({ step, total: 3 }),
      });
      await stream.sleep(500);
    }
  });
});
```

クライアントがタブを閉じたときに裏のループやタイマーが動き続けないよう、`stream.onAbort()` で確実に後処理を入れるのがポイントです。プレーンな文字列をそのまま流したいときは `streamText(c, async (stream) => { await stream.writeln('chunk'); })` を使います。

## WebSocketによる双方向通信

双方向通信が必要なときは、利用するランタイム向けの `upgradeWebSocket` を使います。Hono v5 ではランタイム別パッケージ（Cloudflare Workers は `hono/cloudflare-workers` から移った `@hono/cloudflare-workers`、Node.js は `@hono/node-ws`、Bun は `@hono/bun`）からインポートします。

```ts
import { Hono } from 'hono';
import { upgradeWebSocket } from '@hono/cloudflare-workers';

const app = new Hono();

app.get(
  '/ws',
  upgradeWebSocket(() => ({
    onMessage(event, ws) {
      ws.send(`echo: ${event.data}`);
    },
    onClose() {
      console.log('disconnected');
    },
  })),
);
```

:::message
Cloudflare Workers で複数ユーザー間のチャットのように接続状態を共有したい場合は、単一 Worker インスタンスでは状態が保持されないため、Durable Objects（WebSocket Hibernation API）と組み合わせて使います。
:::

次章からは UI 描画の領域に入り、外部フレームワークなしで HTML を型安全にサーバーレンダリングできる Hono JSX を学びます。
