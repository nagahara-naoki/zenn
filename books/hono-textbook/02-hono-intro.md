---
title: "Honoとは何か"
---

Hono（炎）は Web 標準 API を基盤にした軽量・高速な Web フレームワークです。Cloudflare Workers、Deno、Bun、Node.js、Vercel、AWS Lambda など複数の JavaScript ランタイムで同じコード資産を動かせます。

Hono を「速いだけのフレームワーク」と覚えるのはもったいないです。Hono の特徴は `Request` を受け取って `Response` を返すという Web 標準のモデルを崩さずに、ルーティング、ミドルウェア、型安全な RPC、軽量 JSX までを一貫した設計で扱える点にあります。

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

`new Hono()` でアプリケーションを作り、`app.get()` でルートを登録します。Handler が受け取る `c` は `Context` で、`c.json()` は Web 標準の `Response` を作って返します。Node.js 中心の Express のように `res.json(...)` でレスポンスへ副作用として書き込む方式とは異なり、`Response` を値として `return` するのが Hono の基本形です。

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

すべてのコードが環境差ゼロで動くわけではありません。環境変数の受け取り方、ファイルシステム、データベース接続、WebSocket の接続処理などはランタイムごとに異なります。それでもルーティング、入力検証、エラー処理、業務ロジックといったアプリケーションの骨格を共通化できる点は大きな強みです。

## 素のfetchハンドラーとの違い

Cloudflare Workers や Deno では、Hono を使わずに素の `fetch(request)` ハンドラーだけで API を書くこともできます。エンドポイントが 1〜2 個ならそれでも十分です。しかしエンドポイントが増えると、URL のパス分岐と HTTP メソッド分岐の `if` 文が肥大化し、パスパラメータやクエリ文字列の取り出し方がルートごとにばらつきます。さらに、認証・CORS・ログ出力といった共通処理を差し込む場所が散らばり、想定外の例外を統一した JSON エラーへ変換したり、サーバー側の入出力型をクライアントやテストへ伝えたりしにくくなります。

Hono は Web 標準の扱い方を残したまま、Routing・Context・Middleware・Validator・RPC を薄い層として提供します。

## Expressとの比較

Node.js の定番である Express と比べると、Hono の立ち位置がより明確になります。

| 観点 | Express | Hono |
|---|---|---|
| 前提とする基盤 | Node.js の `http` モジュール | Web 標準の Fetch API（`Request` / `Response`） |
| レスポンスの返し方 | `res.json()` で書き込む | `return c.json()` で `Response` を返す |
| 主な実行環境 | Node.js 中心 | Workers / Bun / Deno / Node.js などマルチランタイム |
| TypeScript の型推論 | 追加設計や型拡張が必要 | ルート定義から RPC クライアントまで型が流れる |
| テスト実行 | HTTP サーバー起動や専用ライブラリ | `app.request()` でメモリ上から直接実行できる |

Express が古いから置き換えるという話ではありません。既存の Node.js ミドルウェア資産に強く依存する場合は Express に分があります。エッジ環境・サーバーレス、TypeScript の型共有、テストの軽快さを重視する場面で Hono は特に力を発揮します。

## Hono v5の設計思想

Hono v5 ではこれまでの「軽量・Web 標準」に加えて2つの明確な方向性が打ち出されました。

1. Smaller（コアを小さく、境界を明確に）：CommonJS ビルドを廃止して ESM 専用となり、ランタイム固有のアダプターは `hono/<runtime>` から独立パッケージ（`@hono/cloudflare-workers` や `@hono/bun` など）へ分離されました。これにより `hono` 本体のインストールサイズは v4 比で約半分（1.32 MB → 0.71 MB）になっています。
2. Agent-first（人間にもコーディングエージェントにも嘘をつかない API）：`c.req.json()` の戻り値が `any` から `unknown` へ改められ、型が実行時の現実を隠さなくなりました。さらに開発サーバーを起動せずにアプリへ直接リクエストを送って JSON で検証できる Hono CLI（`@hono/cli`）や、`AGENTS.md` を同梱した `create-hono` テンプレート、公式の Hono Skills が整備されています。

この「型が嘘をつかない」「サーバーを立てずに即座に検証できる」という性質は、AI コーディングエージェントだけでなく人間が学習・開発するときの体験も良くします。

## 向いている場面と慎重に検討すべき場面

軽量フレームワークであることは強みでもあり、同時に設計責任も伴います。Cloudflare Workers などのエッジ API、TypeScript での型安全な REST API や BFF、小さく始めて徐々に育てたいサービス、軽量な HTML / Islands UI を併設したいアプリにはよく合います。一方で ORM・管理画面・ジョブキュー・認証画面までを強い規約のもとで一括提供するフルスタックフレームワークを求めている場合は、別の選択肢も慎重に検討します。

自由度が高いぶん、Handler・Service・Repository をどう分けるか、エラー形式をどうそろえるかは自分たちで決める必要があります。本書ではその判断基準まで含めて扱います。

次章ではさっそく開発環境を作り、最初の Hono アプリを動かします。`create-hono` で生成される構成を確認し、開発サーバーと Hono CLI の両方で `Request` と `Response` の往復を体験します。
