---
title: "最初のHonoアプリを動かす"
---

Hono v5 のプロジェクトを作成し、ローカルで最初の API を動かします。あわせて、リクエストが届いてレスポンスが返るまでの仕組みを Web 標準の `Request` / `Response` と結びつけて確認します。

Hono v5 では開発サーバーを立ち上げなくても **Hono CLI（`@hono/cli`）** でアプリを直接呼び出せます。ここでは `/health` と `/tasks` の2つのルートを作り、Hono CLI と開発サーバーの両方で動作確認します。

## 必要な環境とv5の前提条件

Hono v5 は ESM 専用になったため、**Node.js 22.12 以降** が必要です。手元のバージョンを確認します。

```sh
node -v
pnpm -v
```

`tsconfig.json` では `moduleResolution` に `"bundler"`（または `"nodenext"` / `"node16"`）を指定します。古い `"node"`（Node10 解決）では `hono/cookie` や `hono/jwt` などのサブパスインポートを解決できません。

```json:tsconfig.json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "skipLibCheck": true,
    "types": ["./worker-configuration.d.ts"]
  }
}
```

## プロジェクトを作成する

`create-hono` を使って、本書の題材となる `hono-task-api` プロジェクトを作成します。テンプレートには `cloudflare-workers` を選びます。

```sh
pnpm create hono@latest hono-task-api
cd hono-task-api
pnpm install
```

Hono v5 世代の `create-hono`（v0.20 以降）では、テンプレートに `AGENTS.md` と `@hono/cli` が標準で含まれます。また、最新の `cloudflare-workers` テンプレートは Vite プラグインと `cloudflare.config.ts`（ポート `5173`）を採用する構成と、従来の Wrangler と `wrangler.jsonc`（ポート `8787`）を使う構成の2系統が公式ドキュメントで案内されています。

:::message
本書では第12章以降の Cloudflare D1 マイグレーションや `@cloudflare/vitest-pool-workers` によるテストまでを一貫して扱いやすくするため、Wrangler と `wrangler.jsonc` を使った構成にそろえて進めます。最新の Vite + `cloudflare.config.ts` テンプレートで開始した場合も、Hono アプリ本体の書き方（`src/index.ts`）と Hono CLI の使い方は同じです。
:::

Wrangler 構成の基本ファイルは次の4つ（＋ `AGENTS.md`）です。

```text
hono-task-api/
├─ src/
│  └─ index.ts          # Honoアプリケーションのエントリーポイント
├─ AGENTS.md            # コーディングエージェント向けの実行・検証手順
├─ package.json         # スクリプトと依存関係（"type": "module"）
├─ tsconfig.json        # TypeScript設定（moduleResolution: "bundler"）
└─ wrangler.jsonc       # Cloudflare WorkersとD1などの設定
```

`wrangler.jsonc` の最小構成は次のようになります。コメントが書ける JSONC 形式を使うと、設定の意図を残せて便利です。

```jsonc:wrangler.jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "hono-task-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01"
}
```

`package.json` には ESM を明示する `"type": "module"` と、開発・型生成・確認用のスクリプトを置きます。

```json:package.json
{
  "name": "hono-task-api",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "wrangler dev",
    "deploy": "wrangler deploy --minify",
    "cf-typegen": "wrangler types --env-interface CloudflareBindings"
  },
  "dependencies": {
    "hono": "^5.0.0"
  },
  "devDependencies": {
    "@hono/cli": "^1.0.0",
    "typescript": "^5.9.0",
    "wrangler": "^4.0.0"
  }
}
```

## 最初のタスク取得ルート

`src/index.ts` を編集し、稼働確認用の `GET /health` と、インメモリ配列を返す `GET /tasks` を用意します。

```ts:src/index.ts
import { Hono } from 'hono';

type Task = {
  id: string;
  title: string;
  completed: boolean;
};

const tasks: Task[] = [
  { id: 'task-1', title: 'Hono v5の仕組みを知る', completed: false },
  { id: 'task-2', title: 'Hono CLIで動作確認する', completed: true },
];

export const app = new Hono();

app.get('/health', (c) => {
  return c.json({ ok: true });
});

app.get('/tasks', (c) => {
  return c.json({ tasks });
});

export default app;
```

`export const app`（名前付きエクスポート）と `export default app`（デフォルトエクスポート）の両方を書いているのは、後続のテストから `app` を読み込みやすくしつつ、Cloudflare Workers のエントリーポイントとしてもそのまま機能させるためです。

## Hono CLIによるサーバーレス動作確認

Hono v5 と同時に正式リリースされた Hono CLI（`@hono/cli` 1.0）で動かしてみます。開発サーバーを別ターミナルで立ち上げる必要はありません。

```sh
pnpm hono routes
pnpm hono request /tasks
```

`hono routes` はソースコードを読まずに登録済みルート一覧を出力し、`hono request /tasks` はアプリを直接ロードして内部の `app.request()` を実行し、結果を JSON で返します。

```json
{
  "ok": true,
  "data": {
    "status": 200,
    "headers": {
      "content-type": "application/json; charset=UTF-8"
    },
    "body": {
      "tasks": [
        { "id": "task-1", "title": "Hono v5の仕組みを知る", "completed": false },
        { "id": "task-2", "title": "Hono CLIで動作確認する", "completed": true }
      ]
    }
  }
}
```

人間が読みやすい生の出力がほしいときは `--plain` オプションを付けます。

```sh
pnpm hono request /health --plain
```

従来の開発サーバーと `curl` による確認もそのまま使えます。

```sh
pnpm dev
# 別ターミナルで実行
curl http://localhost:8787/tasks
```

## リクエストとレスポンスの往復

Hono CLI でも `wrangler dev` でも、Hono アプリケーションの内側で起きている流れは同じです。

```mermaid
sequenceDiagram
  participant Caller as 呼び出し元<br/>(curl / Hono CLI / Workers)
  participant App as Hono App (app.fetch)
  participant Handler as Handler (c) => ...

  Caller->>App: Web標準 Request (GET /tasks)
  App->>App: ルート検索 (/tasks に一致)
  App->>Handler: Context c を渡して実行
  Handler-->>App: c.json({ tasks }) で Response を生成
  App-->>Caller: Web標準 Response (200 OK + JSON)
```

Hono がサーバーを立てずに `hono request` やテストを実行できるのは、アプリケーション全体が `Request` を受け取って `Response` を返す単なる関数（`app.fetch`）として成立しているからです。この構造がマルチランタイム対応や高速テストの基盤になっています。

HTTP リクエストとレスポンスの構成要素と、Web 標準・Hono の対応関係を押さえておくと、これからの章が一本の線でつながります。

| HTTP の要素 | Web 標準 API | Hono での主な扱い |
|---|---|---|
| メソッド・URL・ヘッダー・ボディ | `Request` / `URL` / `Headers` | `c.req`（`HonoRequest`）と `c.req.raw` |
| ステータス・ヘッダー・ボディ | `Response` / `Headers` | `c.json()` / `c.text()` / `c.body()` / `c.html()` |
| クエリ文字列の解析 | `URLSearchParams` | `c.req.query()` / `c.req.queries()` |

次章では HTTP メソッドと URL 設計の基本を押さえながら、Hono の Routing と Handler のルールを整理します。
