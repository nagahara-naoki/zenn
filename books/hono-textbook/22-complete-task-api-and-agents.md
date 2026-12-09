---
title: "小さなAPIの統合とエージェント連携"
---

ここまで第2章から第21章にかけて、Routing・Request / Response・Middleware・Zod・エラー設計・テスト・層分離・Cloudflare D1・JWT 認証と認可・RPC・OpenAPI・JSX まで、Hono v5 の部品を1つずつ最小コードで学んできました。

この章ではそれらを **4エンドポイントだけの小さなメモ API** として1つへ統合し、全体がどう噛み合うかを確認します。さらに Hono v5 が掲げる Agent-first ワークフロー（`@hono/cli` 1.0、`AGENTS.md`、`honojs/skills`、`/llms.txt`）を使い、人間にも AI コーディングエージェントにも安全に検証・改善できる開発サイクルを完成させます。

## 4エンドポイントの最小メモAPI全体像

統合するエンドポイントは次の4本に絞ります。小さくても、実務の API に必要な Middleware・認証・検証・層分離・D1・統一エラー・型公開（`AppType`）のすべてが一気通貫でつながります。

| メソッドとパス | 認証 | 役割 | 成功ステータス |
|---|:---:|---|---|
| `GET /health` | 不要 | 死活監視・疎通確認 | `200 OK` |
| `POST /auth/token` | 不要 | 本人確認後に JWT を発行 | `200 OK` |
| `GET /memos` | JWT 必須 | メモ一覧を取得 | `200 OK` |
| `POST /memos` | JWT 必須 | Zod 検証・重複チェック後に作成 | `201 Created` |

```mermaid
flowchart LR
  C["Client / @hono/cli / Vitest"] --> MW["secureHeaders + requestId + bodyLimit"]
  MW --> H["GET /health"]
  MW --> A["POST /auth/token<br/>hono/jwt sign()"]
  MW --> Auth["requireAuth (JWT 検証)"]
  Auth --> L["GET /memos"]
  Auth --> P["POST /memos<br/>validate('json', schema)"]
  L & P --> S["MemoService<br/>業務ルール"]
  S --> R["MemoRepository<br/>Fake (Test) / D1 (Prod)"]
  MW -. "例外発生時" .-> E["app.onError / app.notFound"]
```

### ディレクトリ構成

```text
src/
├── index.ts                          # 本番エントリーポイント（D1 接続・AppType 公開）
├── app.ts                            # createApp() で Middleware・ルート・エラーを統合
├── lib/
│   ├── errors.ts                     # AppError + registerErrorHandlers()
│   └── validate.ts                   # 統一エラーを返す validate() ラッパー
├── middleware/
│   └── auth.ts                       # requireAuth (hono/jwt + c.set('user'))
├── services/
│   └── memo-service.ts               # Memo / MemoRepository / MemoService
└── repositories/
    └── d1-memo-repository.ts         # Cloudflare D1 実装
```

## アプリ本体の統合（src/app.ts と src/index.ts）

`src/app.ts` では依存する `MemoRepository` の生成関数を外から受け取れる `createApp()` として定義します。Middleware の登録順（セキュリティヘッダー → リクエスト ID → サイズ制限 → エラー登録 → ルートチェーン）もこれまで学んだ原則どおりに並べます。

```ts
// src/app.ts
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sign } from 'hono/jwt';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { registerErrorHandlers } from './lib/errors';
import { validate } from './lib/validate';
import { requireAuth, type JwtUser } from './middleware/auth';
import { MemoService, type MemoRepository } from './services/memo-service';

export type AppBindings = {
  DB: D1Database;
  JWT_SECRET: string;
};

type AppEnv = {
  Bindings: AppBindings;
  Variables: { requestId: string; user: JwtUser };
};

const createMemoSchema = z.object({
  title: z.string().trim().min(1, 'タイトルは必須です').max(100),
});

export const createApp = (getRepo: (env: AppBindings) => MemoRepository) => {
  const app = new Hono<AppEnv>();

  app.use('*', secureHeaders());
  app.use('*', requestId());
  app.use('/memos/*', bodyLimit({ maxSize: 100 * 1024 }));
  registerErrorHandlers(app);

  return app
    .get('/health', (c) => c.json({ status: 'ok', requestId: c.var.requestId }, 200))
    .post('/auth/token', async (c) => {
      const now = Math.floor(Date.now() / 1000);
      const accessToken = await sign(
        { sub: 'user-1', role: 'member', iss: 'memo-api', aud: 'memo-client', iat: now, exp: now + 900 },
        c.env.JWT_SECRET,
        'HS256',
      );
      return c.json({ accessToken, expiresIn: 900 }, 200);
    })
    .use('/memos', requireAuth)
    .get('/memos', async (c) => {
      const items = await new MemoService(getRepo(c.env)).listMemos();
      return c.json({ items }, 200);
    })
    .post('/memos', validate('json', createMemoSchema), async (c) => {
      const memo = await new MemoService(getRepo(c.env)).createMemo(c.req.valid('json').title);
      return c.json(memo, 201);
    });
};
```

本番用の `src/index.ts` は `D1MemoRepository` を接続してデフォルトエクスポートし、Hono RPC 用の `AppType` を公開するだけです。

```ts
// src/index.ts
import { createApp } from './app';
import { D1MemoRepository } from './repositories/d1-memo-repository';

const app = createApp((env) => new D1MemoRepository(env.DB));

export type AppType = typeof app;
export default app;
```

## 統合テスト（app.request + env注入）

`createApp()` へ Fake Repository を渡し、`app.request()` の第3引数でテスト用の `JWT_SECRET` を渡せば、認証から作成・重複エラーまでをサーバーなしで一括テストできます。

```ts
import { describe, expect, it } from 'vitest';
import { createApp, type AppBindings } from './app';
import { createFakeMemoRepo } from './services/memo-service.test';

const testEnv = { JWT_SECRET: 'test-secret-key-at-least-32-chars' } as AppBindings;

describe('Memo API integration', () => {
  it('未認証は 401、JWT 付きならメモ作成と一覧取得が成功する', async () => {
    const app = createApp(() => createFakeMemoRepo());

    const unauth = await app.request('/memos', undefined, testEnv);
    expect(unauth.status).toBe(401);

    const tokenRes = await app.request('/auth/token', { method: 'POST' }, testEnv);
    const { accessToken } = (await tokenRes.json()) as { accessToken: string };

    const createRes = await app.request(
      '/memos',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ title: '統合テストのメモ' }),
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
  });
});
```

## @hono/cli 1.0によるサーバーレス検証フロー

統合したアプリは `@hono/cli` 1.0 を使って、開発サーバーを起動せずにルート構造・複数リクエスト・変更前後の差分までコマンドだけで検証できます。

```bash
# 1. 全ルートと適用 Middleware を構造化一覧で確認
pnpm exec hono routes

# 2. 単発リクエストの動作確認
pnpm exec hono request /health

# 3. 複数エンドポイントをまとめてバッチ実行
pnpm exec hono batch --requests '[
  {"path":"/health"},
  {"path":"/memos"}
]'

# 4. リファクタリング前に応答スナップショットを保存し、変更後に差分を検出
pnpm exec hono snapshot save
pnpm exec hono diff
```

`hono diff` はステータスコードや JSON レスポンス構造の変化をピンポイントで報告するため、「リファクタリングしたらエラー形式が意図せず変わった」といった回帰を Vitest と二重で防げます。HTML / JSX ページを持つ場合は `pnpm exec hono browse` で画面確認も行えます。

## AGENTS.md・honojs/skills・/llms.txtによるエージェント連携

Hono v5 は人間だけでなく AI コーディングエージェント（Claude Code、Cursor、GitHub Copilot 等）が迷わず正確なコードを書ける設計を重視しています。エージェントが Hono v4 時代の古い API（`hono/cloudflare-workers` や `c.json(undefined)` など）を生成してしまう問題を防ぐため、公式の3つの仕組みを組み合わせます。

```mermaid
flowchart LR
  Guide["AGENTS.md + honojs/skills<br/>+ hono.dev/llms.txt"] --> Edit["コード編集"]
  Edit --> Verify["tsc --noEmit<br/>vitest run<br/>hono diff"]
  Verify -- "失敗なら自動修正" --> Edit
  Verify -- "全通過" --> Deploy["wrangler d1 migrations apply<br/>wrangler deploy"]
```

### 1. 公式 Agent Skills の導入

Hono チームが公式メンテナンスしている Skills をプロジェクトへ追加すると、エージェントが v5 の最新規約や `@hono/cli` の使い方を参照できるようになります。

```bash
npx skills add honojs/skills
```

### 2. AGENTS.md にプロジェクト固有ルールを書く

`create-hono` v0.20 以降ではプロジェクト直下へ `AGENTS.md` が同梱されます。ここへ自分のチームの規約を簡潔に追記しておきます。

```markdown
## 開発ルール
- Hono v5（ESM 専用・Node.js 22.12+）を使う。ランタイムアダプターは `@hono/*` を使用する
- ルートはメソッドチェーンで連結し、`export type AppType = typeof app` を壊さない
- 入力検証は `src/lib/validate.ts` の `validate()` を使い、`c.req.json()` を未検証のまま使わない
- 空レスポンスには `c.body(null, 204)` を使い、`c.json(undefined)` は使わない
- 変更後は `pnpm exec tsc --noEmit`、`pnpm exec vitest run`、`pnpm exec hono diff` を実行して確認する
```

### 3. 公式ドキュメントの Markdown 配信（/llms.txt）

`hono.dev` は `https://hono.dev/llms.txt` で全ドキュメントの索引を公開しており、各ドキュメント URL へ `Accept: text/markdown` ヘッダーを送ると HTML の装飾を省いた軽量な Markdown を直接取得できます。エージェントやドキュメント検索スクリプトから最新の Hono v5 API を参照する際の負担を大きく減らせます。

## 本番公開前チェックリストと次の拡張ステップ

最後に本番へデプロイする前の確認項目です。

- `pnpm exec tsc --noEmit`・`pnpm exec vitest run`・D1 結合テスト（`vitest.workers.config.ts`）がすべて通っているか
- `pnpm exec wrangler d1 migrations apply memo-db --remote` をデプロイ前に適用したか
- `pnpm exec wrangler secret put JWT_SECRET` で本番シークレットを登録したか
- `cors()` の `origin`、`secureHeaders()`、`bodyLimit()` が本番設定になっているか

この最小統合をベースに、キャッシュやセッション失効リストが必要なら Cloudflare KV、画像や PDF 保存なら Cloudflare R2、非同期ジョブなら Cloudflare Queues、フルスタック JSX アプリなら HonoX へと段階的に広げられます。

次章では既存の Hono v4 アプリを運用している開発者に向けて、Hono v5 の全変更点と v4 からの安全な移行手順を Before / After 形式で網羅的に整理します。
