---
title: "タスク管理APIの統合とエージェント連携"
---

ここまで、Routing、Middleware、Zod 検証、統一エラー、CRUD、テスト、3層分離、Cloudflare D1、検索・ページネーション、JWT 認証・認可、Hono RPC、OpenAPI、マルチランタイム、Streaming、そして Hono JSX と Signals までを積み上げてきました。

すべての部品を1つの完成プロジェクトとしてつなぎ直し、さらに Hono v5 の特徴である **Agent-first 開発（`@hono/cli` 1.0・`AGENTS.md`・Hono Skills）** を組み込んだ検証ワークフローを仕上げます。

## 完成プロジェクトのディレクトリ構成

最終的に、タスク管理 API は次のような見通しのよいディレクトリ構成に収まります。

```text
hono-task-api/
├─ src/
│  ├─ index.ts                     # Cloudflare Workers エントリーポイント
│  ├─ app.ts                       # アプリ全体の組み立てと AppType エクスポート
│  ├─ errors.ts                    # AppError と統一エラーレスポンス生成
│  ├─ error-handlers.ts            # app.onError() / app.notFound()
│  ├─ lib/
│  │  ├─ password.ts               # Web Crypto PBKDF2 パスワードハッシュ
│  │  └─ validator.ts              # 統一エラーを返す validate() ラッパー
│  ├─ middleware/
│  │  ├─ auth.ts                   # requireAuth (jwt() + currentUser 注入)
│  │  └─ require-role.ts           # ロールベース認可 (RBAC)
│  ├─ schemas/
│  │  ├─ auth.ts                   # 登録・ログインの Zod スキーマ
│  │  └─ task.ts                   # タスク作成・更新・検索クエリの Zod スキーマ
│  ├─ routes/
│  │  ├─ auth.ts                   # /auth/register, /auth/login
│  │  ├─ me.ts                     # /me
│  │  ├─ tasks.ts                  # /tasks CRUD + 検索・ページング
│  │  └─ ui.tsx                    # /ui/* (Hono JSX 確認画面)
│  ├─ services/
│  │  ├─ auth-service.ts           # 登録・ログインの業務ルール
│  │  └─ task-service.ts           # タスク操作と所有者認可ルール
│  ├─ repositories/
│  │  ├─ task-repository.ts        # TaskRepository 契約 + InMemory 実装
│  │  ├─ d1-task-repository.ts     # Cloudflare D1 SQL 実装
│  │  └─ d1-user-repository.ts     # ユーザー永続化の D1 実装
│  └─ types/
│     ├─ env.ts                    # AppEnv (Bindings + Variables)
│     ├─ task.ts                   # Task / TaskListResult 型
│     └─ user.ts                   # User / UserRole 型
├─ migrations/
│  ├─ 0001_create_tasks.sql
│  ├─ 0002_create_users.sql
│  └─ 0003_add_user_id_to_tasks.sql
├─ test/
│  ├─ task-service.test.ts         # Service 単体テスト（高速）
│  ├─ tasks.test.ts                # app.request() / testClient() テスト
│  └─ d1-task-repository.workers.test.ts # Workers + D1 統合テスト
├─ AGENTS.md                       # コーディングエージェント向け指示書
├─ package.json
├─ tsconfig.json
├─ vitest.workers.config.ts
└─ wrangler.jsonc
```

## src/app.tsによる統合

`src/app.ts` に、グローバル Middleware、エラーハンドラー、各機能ルートをチェーン接続でまとめます。

```ts:src/app.ts
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { createErrorResponse } from './errors';
import { errorHandler, notFoundHandler } from './error-handlers';
import { authRoute } from './routes/auth';
import { meRoute } from './routes/me';
import { tasksRoute } from './routes/tasks';
import type { AppEnv } from './types/env';

export const createApp = () => {
  const app = new Hono<AppEnv>();

  app.use(logger());
  app.use('*', requestId());
  app.use('*', secureHeaders());
  app.use(
    '*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) =>
        c.json(
          createErrorResponse('HTTP_ERROR', 'Request body too large'),
          413,
        ),
    }),
  );
  app.use('*', (c, next) => {
    const origins = (c.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim());
    return cors({
      origin: (origin) => (origins.includes(origin) ? origin : ''),
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    })(c, next);
  });

  app.notFound(notFoundHandler);
  app.onError(errorHandler);

  const routes = app
    .get('/health', (c) => c.json({ ok: true, requestId: c.var.requestId }))
    .route('/auth', authRoute)
    .route('/me', meRoute)
    .route('/tasks', tasksRoute);

  return routes;
};

export type AppType = ReturnType<typeof createApp>;
```

`src/index.ts` は `export const app = createApp(); export default app;` の2行だけに保ちます。型推論を活かすために、`.route()` チェーンの戻り値 `routes` を `createApp()` から返している点がポイントです。

## Hono CLI 1.0によるシナリオ検証と差分チェック

Hono v5 と同時に登場した `@hono/cli` 1.0 は人間にも AI コーディングエージェントにも使いやすい検証コマンド群を備えています。すべてのコマンドが開発サーバーを起動せずに直接アプリを実行し、機械判読しやすい JSON を返します。

```mermaid
flowchart LR
  Code["コード変更"] --> Routes["hono routes<br/>ルート一覧を確認"]
  Routes --> Batch["hono batch -<br/>登録→ログイン→CRUD の<br/>連続シナリオを検証"]
  Batch --> Diff["hono diff<br/>直前コミットとの<br/>応答差分を自動検出"]
  Diff --> Test["pnpm test<br/>Vitest + Workers D1 テスト"]
```

### 複数ステップを検証する `hono batch`

`hono batch -` に JSONL を渡すと、前のステップのレスポンスから `save` で値（JWT トークンや作成されたタスク ID）を抜き出し、後続ステップのヘッダーやパスへ差し込みながら `expect` を検証できます。

```sh
pnpm hono batch - <<'EOF'
{"method":"GET","path":"/health","expect":{"status":200,"body":{"ok":true}}}
{"method":"POST","path":"/auth/register","body":{"email":"alice@example.com","password":"password123"},"expect":{"status":201}}
{"method":"POST","path":"/auth/login","body":{"email":"alice@example.com","password":"password123"},"expect":{"status":200},"save":{"token":"accessToken"}}
{"method":"POST","path":"/tasks","headers":{"Authorization":"Bearer {{token}}"},"body":{"title":"batchで検証"},"expect":{"status":201},"save":{"taskId":"task.id"}}
{"method":"GET","path":"/tasks/{{taskId}}","headers":{"Authorization":"Bearer {{token}}"},"expect":{"status":200,"body":{"task":{"title":"batchで検証"}}}}
EOF
```

### リファクタリング前後の差分を見る `hono diff`

リファクタリングを行ったあと `pnpm hono diff` を実行すると、一時的な git worktree を使って直前コミットのアプリと現在の作業ツリーの両方に GET リクエストを流し、レスポンスやルート一覧の差分（`added` / `removed` / `changed`）を報告してくれます。HTML ページやクライアント JSX を確認したいときは、happy-dom 上で JavaScript を実行できる `hono browse` も使えます。

## AGENTS.mdとHono Skills

コーディングエージェントと一緒に Hono プロジェクトを開発するときは、次の3点を整えておくと精度が上がります。

1. プロジェクトルートに `AGENTS.md` を置き、エージェントがバックグラウンドの開発サーバーを起動して止まらないよう Hono CLI の利用を明記します（既存プロジェクトへは `npx @hono/cli agent-init` で自動追加できます）。
   ```markdown:AGENTS.md
   ## Hono CLI
   Run `pnpm hono --help` first, and use Hono CLI (`hono routes`, `hono request`, `hono batch`, `hono diff`) instead of starting a dev server to verify changes.
   ```
2. Hono 公式リポジトリ `honojs/skills` が提供する Agent Skills（`hono`、`hono-jsx` など）を導入し、エージェントが v5 準拠の API 仕様と Hono CLI の使い方を正確に参照できるようにします。
   ```sh
   npx skills add honojs/skills
   # または GitHub CLI: gh skill install honojs/skills hono
   ```
3. `hono.dev` は `/llms.txt`（一覧）、`/llms-full.txt`（全量）、各ページでの `Accept: text/markdown` ヘッダーに対応しているため、エージェントが最新の v5 仕様を軽量に取得できます。

## 完成チェックリスト

ローカルで次のコマンドがすべてエラーなく完了すれば、タスク管理 API は完成です。

```sh
pnpm wrangler d1 migrations apply hono-task-api-db --local
pnpm cf-typegen
pnpm exec tsc --noEmit
pnpm test
pnpm vitest run --config vitest.workers.config.ts
pnpm hono routes
```

次章ではすでに Hono v4 を使っている方やネット上の v4 記事を読み解く方のために、『Hono v5 の変更点と v4 からの移行』を一望できる形でまとめます。
