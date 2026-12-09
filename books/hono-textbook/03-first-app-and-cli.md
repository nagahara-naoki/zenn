---
title: "最初のHonoアプリを動かす"
---

ここからは実際にプロジェクトを作成し、最初の Hono アプリを動かします。従来の「ローカルサーバーを起動して `curl` で叩く」確認方法に加えて、Hono v5 で強力になった **`@hono/cli` 1.0** を使い、サーバーを起動せずにエンドポイントを検証する流れまで一通り体験します。

## 前提環境の確認

Hono v5 は ESM 専用になったため、**Node.js 22.12 以降** が必要です。手元のバージョンを先に確認しておきます。

```bash
node -v   # v22.12.0 以上であること
pnpm -v   # インストール済みであること（npm や bun でも可）
```

## create-honoでプロジェクトを作成する

公式のスキャフォールドツール `create-hono` で新しいプロジェクトを作ります。

```bash
pnpm create hono@latest my-hono-app
```

対話プロンプトでは次の組み合わせを選びます。

- Template：`cloudflare-workers`（本書では Wrangler を用いる構成で進めます）
- Install project dependencies：`Yes`
- Package manager：`pnpm`

作成後、プロジェクトディレクトリへ移動すると、おおむね次のようなファイルが揃います。

```text
my-hono-app/
├── AGENTS.md           # コーディングエージェント向けの規約ガイド（v0.20+で同梱）
├── package.json        # 依存関係とスクリプト（hono@^5、wrangler、@hono/cli 等）
├── tsconfig.json       # TypeScript設定（ESM・moduleResolution: "bundler"）
├── wrangler.jsonc      # Cloudflare Workers の設定ファイル
└── src/
    └── index.ts        # アプリのエントリーポイント
```

:::message
Cloudflare Workers のテンプレートでは、従来の `wrangler.jsonc` に加えて Vite + `cf` CLI（`cloudflare.config.ts`）を使う構成も選べるようになっています。どちらを選んでも Hono アプリ本体（`src/index.ts`）の書き方はまったく同じです。本書では D1 マイグレーションや型生成との対応が分かりやすい `wrangler.jsonc` で統一します。
:::

## 最初のHonoアプリとエントリーポイントの仕組み

生成された `src/index.ts` を開くと、わずか数行のコードが入っています。

```ts
import { Hono } from 'hono';

const app = new Hono();

app.get('/', (c) => {
  return c.text('Hello Hono!');
});

export default app;
```

短いコードですが、ここに Hono の重要な仕組みが3つ詰まっています。

- `new Hono()`：ルーター・Middleware スタック・エラーハンドラーを束ねたアプリインスタンスを生成する。
- `app.get('/', (c) => ...)`：`GET /` に対する Handler を登録する。引数の `c` は Context オブジェクトで、リクエスト読み取りとレスポンス生成の両方を担う。
- `export default app`：Cloudflare Workers ランタイムは、デフォルトエクスポートされたオブジェクトの `.fetch(request, env, ctx)` メソッドをリクエストごとに呼び出す。`Hono` インスタンスは `.fetch` を標準で備えているため、そのまま渡すだけで動く。

## tsconfig.jsonとwrangler.jsoncの重要項目

Hono v5 でエラーを起こさないために、`tsconfig.json` と `wrangler.jsonc` の設定ポイントを確認しておきます。

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "types": ["./worker-configuration.d.ts"]
  }
}
```

Hono v5 では `package.json` の `exports` フィールドで多数のサブパス（`hono/jwt` や `hono/jsx/signal` など）を公開しているため、`moduleResolution` は **`"bundler"`**（または `"node16"` / `"nodenext"`）の指定が必要です。古い `"node"` のままだとサブパスのインポート解決に失敗します。また `strict: true` を有効にしておくことで、第5章の `c.req.json()` の `unknown` 化などの恩恵を最大限に受けられます。

`wrangler.jsonc` は Workers の名前・エントリーポイント・互換性日付（`compatibility_date`）を定義する設定ファイルです。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-hono-app",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01"
}
```

`compatibility_date` は Workers ランタイムの挙動を固定する日付で、新規プロジェクトでは作成時点の新しい日付を指定します。第12章で Cloudflare D1 を使う際も、このファイルへバインディング設定を追記します。

## 開発サーバーとcurlでの動作確認

まずは従来どおりローカル開発サーバーを起動して確認します。

```bash
pnpm dev
```

別ターミナルから `curl` でリクエストを送ると、レスポンスのステータスライン・ヘッダー・ボディをそのまま観察できます。

```bash
curl -i http://localhost:8787/
```

```text
HTTP/1.1 200 OK
Content-Type: text/plain; charset=UTF-8

Hello Hono!
```

`-i` オプションを付けるとステータスコードとレスポンスヘッダーも表示されるため、`Content-Type` の確認やデバッグに便利です。

## @hono/cli 1.0によるサーバーレス検証

Hono v5 とあわせて正式版 1.0 となった **`@hono/cli`** を使うと、開発サーバーを起動しなくてもコマンド1発で Hono アプリを直接読み込み、ルート確認やリクエスト送信を行えます。

```mermaid
flowchart LR
  subgraph Dev["従来の確認フロー"]
    S1["pnpm dev でサーバー起動"] --> S2["別ターミナルで curl"] --> S3["サーバー停止"]
  end
  subgraph CLI["@hono/cli 1.0 のフロー"]
    C1["hono routes / request / diff"] --> C2["src/index.ts を直接実行して即結果表示"]
  end
```

未導入の場合は開発依存として追加します（`create-hono` の最新テンプレートには最初から含まれます）。

```bash
pnpm add -D @hono/cli
```

日常開発で特に活躍する主要サブコマンドは次の6つです。

| コマンド | 役割 | 主な使いどころ |
|---|---|---|
| `hono routes` | アプリに登録された全ルートとメソッドを一覧表示 | ルート漏れ・パスの重複・Middleware 適用範囲の確認 |
| `hono request <path>` | サーバー起動なしで単発リクエストを送信 | 実装直後の素早い動作確認（`-X POST -d '...' -H '...'` 対応） |
| `hono batch` | 複数リクエストを一括実行して結果を構造化出力 | 正常系・異常系をまとめたスモークチェック |
| `hono snapshot save` | 現在のルート応答をスナップショットとして保存 | リファクタリング前の挙動固定 |
| `hono diff` | 保存済みスナップショットと現在の応答差分を検出 | 意図しない破壊的変更やステータス変化の検知 |
| `hono browse` | ローカル確認用のブラウザ連携 | HTML / JSX ページの表示確認 |

実際に `hono routes` と `hono request` を試してみましょう。

```bash
pnpm exec hono routes
pnpm exec hono request /
```

ポート番号の競合やサーバーの再起動待ちが発生せず、CI や AI コーディングエージェントからもそのまま実行できる点が大きな利点です。

## 最初のJSON APIを追加して試す

最後に `src/index.ts` へ JSON を返す `/health` ルートを1本足して、変更がどう反映されるか確かめます。

```ts
import { Hono } from 'hono';

const app = new Hono();

app.get('/', (c) => c.text('Hello Hono!'));
app.get('/health', (c) => c.json({ status: 'ok', version: '1.0.0' }));

export default app;
```

`pnpm exec hono routes` で `/health` が増えたことを確認し、`pnpm exec hono request /health` を実行すると `200 OK` と JSON ボディが即座に返ってきます。

開発環境と検証の手段が整いました。次章では API の骨格となる **Routing と HTTP メソッドの設計** に入り、`app.get()` から `app.on()`、パスパラメータ、登録順、Hono v5 のワイルドカード規則までを1つずつ詳しく学びます。
