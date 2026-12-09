---
title: "Honoとは何か"
---

Hono（炎）は Web 標準 API を基盤にした軽量・高速な Web フレームワークです。Cloudflare Workers、Deno、Bun、Node.js、Vercel、AWS Lambda など複数の JavaScript ランタイムで同じコード資産を動かせます。

Hono の特徴は `Request` を受け取って `Response` を返すという Web 標準のモデルを崩さずに、ルーティング、ミドルウェア、型安全な RPC、軽量 JSX までを一貫した設計で扱える点にあります。

## 最小のコード

Hono の最小アプリケーションは数行で書けます。

```ts:src/index.ts
import { Hono } from 'hono';

const app = new Hono();

app.get('/health', (c) => {
  return c.json({ ok: true });
});

export default app;
```

`new Hono()` でアプリケーションを作り、`app.get()` でルートを登録します。Handler が受け取る `c` は `Context` で、`c.json()` は Web 標準の `Response` を作って返します。Express のように `res.json(...)` でレスポンスへ副作用として書き込む方式とは異なり、`Response` を値として `return` するのが Hono の基本形です。

## Web標準APIを核にする理由

Hono が複数の環境で動くのは、フレームワークの中心が Node.js 固有の `http.IncomingMessage` や `ServerResponse` ではなく Web 標準の `Request`、`Response`、`Headers`、`URL`、`fetch` で構成されているからです。

```mermaid
flowchart LR
  WS["Web標準API<br/>Request / Response / Headers / URL"] --> Core["Hono Core<br/>Routing / Context / Middleware"]
  Core --> CF["Cloudflare Workers<br/>export default app"]
  Core --> Node["Node.js<br/>@hono/node-server"]
  Core --> Bun["Bun<br/>Bun.serve / @hono/bun"]
  Core --> Deno["Deno<br/>Deno.serve / @hono/deno"]
```

環境変数の受け取り方、ファイルシステム、データベース接続、WebSocket の接続処理などはランタイムごとに異なります。それでもルーティング、入力検証、エラー処理、業務ロジックといったアプリケーションの骨格を共通化できます。

## Expressとの比較

Node.js の定番である Express と比べると、Hono の立ち位置が明確になります。

| 観点 | Express | Hono |
|---|---|---|
| 前提とする基盤 | Node.js の `http` モジュール | Web 標準の Fetch API（`Request` / `Response`） |
| レスポンスの返し方 | `res.json()` で書き込む | `return c.json()` で `Response` を返す |
| 主な実行環境 | Node.js 中心 | Workers / Bun / Deno / Node.js などマルチランタイム |
| TypeScript の型推論 | 追加設計や型拡張が必要 | ルート定義から RPC クライアントまで型が流れる |
| テスト実行 | HTTP サーバー起動や専用ライブラリ | `app.request()` でメモリ上から直接実行できる |

既存の Node.js ミドルウェア資産に強く依存する場合は Express に分があります。エッジ環境・サーバーレス、TypeScript の型共有、テストの軽快さを重視する場面で Hono は力を発揮します。

## Hono v5の設計思想

Hono v5 ではこれまでの「軽量・Web 標準」に加えて2つの方向性が打ち出されました。

1. Smaller（コアを小さく、境界を明確に）：CommonJS ビルドを廃止して ESM 専用となり、ランタイム固有のアダプターは `hono/<runtime>` から独立パッケージ（`@hono/cloudflare-workers` や `@hono/bun` など）へ分離されました。これにより `hono` 本体のインストールサイズは v4 比で約半分（1.32 MB → 0.71 MB）になっています。
2. Agent-first（人間にもコーディングエージェントにも嘘をつかない API）：`c.req.json()` の戻り値が `any` から `unknown` へ改められ、型が実行時の現実を隠さなくなりました。開発サーバーを起動せずにアプリへ直接リクエストを送って JSON で検証できる Hono CLI（`@hono/cli`）や、`AGENTS.md` を同梱した `create-hono` テンプレート、公式の Hono Skills が整備されています。

軽量フレームワークは自由度が高いぶん、層分離やエラー形式を自分たちで決める必要があります。本書ではその判断基準も各章で整理します。

次章ではさっそく開発環境を作り、最初の Hono アプリと Hono CLI を動かします。
