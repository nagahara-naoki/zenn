---
title: "Honoとは何か"
---

Hono（炎）は日本語の「炎」を名前の由来に持つ、TypeScript ファーストの超軽量 Web フレームワークです。Cloudflare Workers での高速動作を出発点とし、現在では Node.js・Bun・Deno・AWS Lambda・Vercel・Netlify まで同じコードで動かせるマルチランタイムの標準的な選択肢になっています。

この章では Hono が何を解決するフレームワークなのか、なぜ Web 標準 API を中心に据えているのか、そして Hono v5 が掲げる「Smaller & Agent-first」の意味を整理します。

## Honoが解決する問題

従来の Node.js 向けフレームワーク（Express など）は、Node.js 固有の `http.IncomingMessage` と `http.ServerResponse` に強く結びついていました。そのため Cloudflare Workers や Deno、Bun といった新しいランタイムへ移ろうとすると、リクエストの読み方やミドルウェアの仕組みから書き直す必要がありました。また TypeScript が前提ではなかった時代に設計されているため、パスパラメータやバリデーション後の型、クライアントとの型共有には追加の工夫が必要でした。

Hono はこの2つの課題を次の設計で正面から解決します。

1. **Web 標準 API だけで動くコア**：Node.js 固有 API に依存せず、`Request`・`Response`・`Headers`・`URL`・`fetch` をそのまま扱う。
2. **TypeScript の型推論をフレームワークの中心に置く**：ルート定義・バリデーション・Context・RPC クライアントまで型が途切れず伝播する。
3. **外部依存ゼロ・超軽量**：コア自体が依存パッケージを持たず、コールドスタートが重要なエッジ／サーバーレス環境でも素早く立ち上がる。

## Web標準APIの基礎（Request・Response・Headers・URL）

Hono の API を深く理解する近道は、裏側にある Web 標準オブジェクトの役割を知っておくことです。HTTP は「クライアントがリクエストを送り、サーバーがレスポンスを返す」という1往復のやり取りで成り立っており、リクエスト同士が状態を共有しない性質（ステートレス）を持ちます。

```mermaid
flowchart LR
  subgraph Web["Web標準API (Fetch API)"]
    Req["Request<br/>method / url / headers / body"]
    URL["URL / URLSearchParams<br/>pathname / searchParams"]
    Res["Response<br/>status / headers / body"]
  end
  Req --> Hono["Hono<br/>Routing + Middleware + Context"]
  URL --> Hono
  Hono --> Res
```

Web 標準 API の主要な登場人物は次の4つです。

- `Request`：HTTP メソッド、URL、ヘッダー、ボディを持つリクエスト表現。`await req.json()` や `await req.text()` でボディを読む。
- `Response`：ステータスコード、ヘッダー、ボディを持つレスポンス表現。`Response.json(data, { status: 201 })` のように生成する。
- `Headers`：大文字・小文字を区別せずに HTTP ヘッダーを扱うマップ構造。
- `URL` / `URLSearchParams`：`https://example.com/memos?tag=ts&limit=10` のような URL からパスやクエリパラメータを安全に分解・組み立てる。

実は Web 標準 API だけでも最小のサーバーは書けます。

```ts
// Web標準APIだけで書いた最小のハンドラー
const handle = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  if (req.method === 'GET' && url.pathname === '/health') {
    return Response.json({ status: 'ok' });
  }
  return Response.json({ error: 'Not Found' }, { status: 404 });
};
```

しかし実務では、動的パス（`/memos/:id`）の抽出、認証や CORS といった共通処理の差し込み、入力バリデーション、エラーの一元処理がすぐに必要になります。Hono はこの `handle(req)` の薄さを壊さずに、ルーティング・Context・Middleware・型推論だけを上乗せしてくれます。

```ts
import { Hono } from 'hono';

const app = new Hono();

app.get('/health', (c) => {
  return c.json({ status: 'ok' });
});

export default app; // app.fetch(req, env, ctx) がそのまま Web 標準ハンドラー
```

Hono のアプリインスタンスが持つ `app.fetch` は、まさに `(request: Request) => Response | Promise<Response>` の関数です。だからどのランタイムでも同じコードが動き、テストでも HTTP サーバーを起動せずに `app.request('/health')` で直接呼び出せます。

## 高速・軽量とは何を意味するのか

Hono が「高速」と呼ばれる理由は大きく2つあります。

1つ目は **ルーターの設計** です。Hono は複数のルーター実装（`RegExpRouter`・`TrieRouter`・`LinearRouter` など）を備えており、デフォルトの `SmartRouter` が登録されたルート構成を見て最適なルーターを自動で選びます。ほとんどの API では全ルートを1つの正規表現へコンパイルする `RegExpRouter` が使われ、ルート数が増えても O(1) に近い速度で照合が終わります。

2つ目は **パッケージの軽さ** です。Hono はコアの外部依存がゼロで、必要な Middleware やヘルパー（`hono/jwt`、`hono/cors`、`hono/streaming` など）をサブパスから個別にインポートする構成になっているため、使わないコードがバンドルに混ざりません。

## Hono v5の2本柱（Smaller & Agent-first）

2026年リリースの **Hono v5.0.0** では、これまでの良さを引き継ぎつつ「Smaller」と「Agent-first」の2軸で大きく刷新されました。

| 軸 | Hono v5 の主な進化 | 開発者にとってのメリット |
|---|---|---|
| Smaller（小型化・純化） | ESM 専用化（Node.js 22.12+）、ランタイムアダプターを `@hono/*` へ分離、非推奨 API 削除 | パッケージサイズが 1.32 MB → 0.71 MB（約46%減）へ縮小 |
| 型・挙動の厳格化 | `c.req.json()` の `unknown` 化、`c.json(undefined)` の `TypeError` 化、非 `Error` throw のラップ | 曖昧な型や実行時の落とし穴を早期に発見できる |
| 新しい表現力 | `hono/handler`（`defineHandler`）、`hono/jsx/signal`（Signals）を実験的に追加 | 独立テスト可能な Handler と、再描画の少ないクライアント UI |
| Agent-first | `@hono/cli` 1.0、`create-hono` の `AGENTS.md` 同梱、`honojs/skills`、`/llms.txt` | 人間にも AI エージェントにも検証しやすい開発体験 |

特に「Agent-first」は単なる流行語ではなく、`@hono/cli` によって「開発サーバーを起動せずにルート一覧の取得・リクエスト検証・スナップショット差分チェックを構造化出力で完結できる」という、人間の日常開発にもそのまま効く実用的な改善をもたらしています。

## 他のフレームワークとの違いと向き不向き

既存のフレームワークと比べると、Hono の立ち位置がはっきりします。

| 比較対象 | 主な特徴 | Hono との違い |
|---|---|---|
| Express | Node.js の定番。歴史と情報量が膨大 | Express は Node.js 固有 API 依存・型推論が弱い。Hono は Web 標準・TS ファースト・高速 |
| Fastify | Node.js 向けの高速フレームワーク・プラグイン体系 | Fastify は Node.js 特化でスキーマ駆動が強力。Hono はエッジ含むマルチランタイム対応が強み |
| NestJS | DI コンテナ・デコレーターを備えたフルスタック志向 | NestJS は大規模チームの規約統一に強い。Hono は軽量で必要な層だけを自分で選べる |
| Next.js（Route Handlers） | React フロントエンドと一体化したフルスタック | UI と一体なら Next.js、独立した軽量 API やエッジ配信・複数クライアント向けなら Hono |

### Honoが向いている開発・向いていない開発

Hono が特に力を発揮するのは、Cloudflare Workers などのエッジ／サーバーレス環境で動く API、TypeScript のフロントエンドと Hono RPC で型を共有する BFF やモノレポ、OpenAPI で外部公開する REST API、そして軽量な SSR / Islands サイトです。

逆に、ORM・管理画面・ジョブキュー・認可基盤まで1つの規約で丸ごと提供してくれる「全部入りフレームワーク」（Rails や Laravel、NestJS のような構成）を求める場合は、自分で層やライブラリを選ぶ Hono よりもフルスタックフレームワークの方が立ち上がりが早いことがあります。

本書では Hono の「軽くて見通しがよい」という長所を活かし、必要な設計要素だけを1章ずつ積み上げていきます。次章ではプロジェクトを作成し、ローカルサーバーと `@hono/cli` 1.0 の両方で最初の Hono アプリを動かします。
