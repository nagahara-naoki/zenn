---
title: "Streaming・SSE・WebSocket"
---

通常の REST API はリクエストを受け取り、処理を終えてから JSON を1回返して終了します。しかし AI の生成テキストを逐次表示したい、重い一括処理の進捗を画面へリアルタイムに届けたい、複数人でのチャットのように双方向通信したいといった要件では、通常の JSON 応答だけでは足りません。

Hono が提供する Streaming・SSE（Server-Sent Events）・WebSocket の使い分けと実装方法を整理します。

## 通信方式の選び方

リアルタイム性が必要になったときも、いきなり WebSocket を選ぶ必要はありません。接続が長くなるほど認証・切断処理・スケーリングの設計コストが上がるため、要件を満たす最もシンプルな通信方式を選びます。

```mermaid
flowchart TD
  Q1{"リアルタイム更新や<br/>逐次配信が必要?"} -->|No| REST["通常の REST API<br/>(c.json)"]
  Q1 -->|Yes| Q2{"クライアントからも<br/>常時メッセージを送る?"}
  Q2 -->|Yes| WS["WebSocket<br/>(双方向・状態管理が必要)"]
  Q2 -->|No| Q3{"イベント種別・再接続がほしい?"}
  Q3 -->|Yes| SSE["SSE (streamSSE)<br/>サーバー → クライアントの一方向"]
  Q3 -->|No| Stream["Streaming (streamText / stream)<br/>1回の長い応答を分割送信"]
```

| 方式 | 通信の向き | 向いている用途 |
|---|---|---|
| Streaming | 1回の応答を分割送信 | CSV エクスポート、長いログ出力、LLM の逐次生成 |
| SSE | サーバー → クライアント（HTTP） | 通知、ジョブ進捗、ダッシュボード更新 |
| WebSocket | 双方向（専用接続） | チャット、共同編集、リアルタイムゲーム |

## Streaming（streamText / stream）

`hono/streaming` の `streamText()` を使うと、テキストチャンクを準備できた分からクライアントへ流し込めます。

```ts
import { Hono } from 'hono';
import { streamText } from 'hono/streaming';
import { requireAuth } from './middleware/auth';

const app = new Hono();

app.get('/tasks/export.csv', requireAuth, async (c) => {
  // 認証や入力検証は必ずストリーム開始前に終える
  const user = c.var.currentUser;
  const tasks = await listUserTasks(user.id);

  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', 'attachment; filename="tasks.csv"');

  return streamText(c, async (stream) => {
    await stream.writeln('id,title,completed');
    for (const task of tasks) {
      await stream.writeln(`${task.id},"${task.title.replaceAll('"', '""')}",${task.completed}`);
    }
  });
});
```

Streaming で最も大切な設計ルールは **認証・認可・入力検証・データ存在チェックを必ずストリームを返す前に終わらせる** ことです。一度 `200 OK` のヘッダーを送り出してしまうと、途中でエラーが起きてもステータスコード `401` や統一 JSON エラーへ戻せなくなります。

## SSE（streamSSE）

サーバーからクライアントへ構造化イベントを継続配信したいときは `streamSSE()` を使います。通常の HTTP 上で動くためプロキシや認証と相性がよく、ブラウザ標準の `EventSource` には自動再接続機能も備わっています。

```ts
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

const app = new Hono();

app.get('/jobs/:id/events', (c) => {
  return streamSSE(c, async (stream) => {
    let closed = false;
    stream.onAbort(() => {
      closed = true;
    });

    for (let step = 1; step <= 3; step++) {
      if (closed) break;

      await stream.writeSSE({
        id: String(step),
        event: 'progress',
        data: JSON.stringify({ step, total: 3 }),
      });
      await stream.sleep(1000);
    }

    if (!closed) {
      await stream.writeSSE({
        event: 'complete',
        data: JSON.stringify({ ok: true }),
      });
    }
  });
});
```

クライアントがタブを閉じたときに裏側のループが走り続けないよう、`stream.onAbort()` で切断を検知して処理を打ち切る実装が実務では重要です。ブラウザ側では `EventSource` で受け取ります。

```ts
const source = new EventSource('/jobs/job-1/events');
source.addEventListener('progress', (event) => {
  console.log(JSON.parse(event.data));
});
source.addEventListener('complete', () => {
  source.close();
});
```

## WebSocket（@hono/cloudflare-workers）

双方向通信が必要なときは `upgradeWebSocket()` を使います。**Hono v5 ではランタイム別アダプターが分離されたため、`@hono/cloudflare-workers` をインストールしてそこからインポートします**（v4 の `hono/cloudflare-workers` は廃止されました）。

```sh
pnpm add @hono/cloudflare-workers
```

```ts:src/ws.ts
import { Hono } from 'hono';
import { upgradeWebSocket } from '@hono/cloudflare-workers';

const app = new Hono();

app.get(
  '/ws',
  upgradeWebSocket((_c) => ({
    onOpen(_event, ws) {
      ws.send(JSON.stringify({ type: 'connected' }));
    },
    onMessage(event, ws) {
      ws.send(JSON.stringify({ type: 'echo', data: String(event.data) }));
    },
    onClose() {
      console.log('WebSocket closed');
    },
  })),
);

export default app;
```

Bun では `@hono/bun`、Deno では `@hono/deno`、Node.js では `@hono/node-ws` とランタイムごとに対応するアダプターから `upgradeWebSocket` を読み込みます。なお、Cloudflare Workers で複数の接続ユーザー同士へブロードキャストする（チャット部屋など）場合は、ステートレスな Worker 単体では接続を共有できないため Durable Objects と組み合わせます。

次章からは JSON だけでなく HTML とインタラクティブな UI を Hono だけで構築する Hono JSX の世界に入ります。まずはサーバーサイド HTML 描画から始めます。
