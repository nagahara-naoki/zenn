---
title: "小さなAPIの統合とエージェント連携"
---

ここまで1章1テーマで学んできた部品を、4つのエンドポイントだけを持つ小さなメモ API として1つに統合します。あわせて Hono v5 の柱である Agent-first ワークフロー（`@hono/cli` 1.0、`AGENTS.md`、`honojs/skills`）を使い、人間にも AI エージェントにも検証しやすい開発サイクルを組み立てます。

## 4エンドポイントの最小メモAPI構成

統合する API は次の4ルートだけに絞ります。これでヘルスチェック、JWT 認証、Zod バリデーション、層分離、統一エラー処理のすべてが一気通貫につながります。

```mermaid
flowchart LR
  C["Client / @hono/cli"] --> MW["secureHeaders + requestId"]
  MW --> H["GET /health"]
  MW --> A["POST /auth/token<br/>JWT 発行"]
  MW --> Auth["requireAuth (JWT 検証)"]
  Auth --> L["GET /memos<br/>一覧取得"]
  Auth --> P["POST /memos<br/>Zod 検証 + 作成"]
  L & P --> S["MemoService -> Repository"]
  MW -. "例外発生時" .-> E["app.onError / app.notFound"]
```

## アプリ本体の組み立て（src/app.ts）

第6章〜第15章で作った Middleware・検証ヘルパー・エラーハンドラー・Service を1か所へ束ねます。依存する `MemoRepository` を引数で受け取れるようにしておくと、テストではメモリ実装、本番の `src/index.ts` では Cloudflare D1 実装を差し込めます。

```ts
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { requestId } from 'hono/request-id';
import { sign } from 'hono/jwt';
import { z } from 'zod';
import { validate } from './validate';
import { requireAuth, type JwtUser } from './auth';
import { registerErrorHandlers } from './errors';
import { MemoService, type MemoRepository } from './memo-service';

type AppEnv = {
  Bindings: { JWT_SECRET: string };
  Variables: { user: JwtUser };
};

const createMemoSchema = z.object({ title: z.string().trim().min(1).max(100) });

export const createApp = (getRepo: (env: AppEnv['Bindings']) => MemoRepository) => {
  const app = new Hono<AppEnv>();

  app.use('*', secureHeaders());
  app.use('*', requestId());
  registerErrorHandlers(app);

  const routes = app
    .get('/health', (c) => c.json({ status: 'ok' }))
    .post('/auth/token', async (c) => {
      const now = Math.floor(Date.now() / 1000);
      const accessToken = await sign(
        { sub: 'user-1', role: 'member', iss: 'memo-api', aud: 'memo-client', iat: now, exp: now + 900 },
        c.env.JWT_SECRET,
        'HS256',
      );
      return c.json({ accessToken });
    })
    .use('/memos/*', requireAuth)
    .get('/memos', async (c) => {
      const items = await new MemoService(getRepo(c.env)).listMemos();
      return c.json({ items });
    })
    .post('/memos', validate('json', createMemoSchema), async (c) => {
      const memo = await new MemoService(getRepo(c.env)).createMemo(c.req.valid('json').title);
      return c.json(memo, 201);
    });

  return routes;
};
```

エントリーポイント（`src/index.ts`）では `D1MemoRepository` を渡してエクスポートし、RPC 用の型も公開します。

```ts
import { createApp } from './app';
import { D1MemoRepository } from './d1-memo-repository';

const app = createApp((env) => new D1MemoRepository(env.DB));

export type AppType = typeof app;
export default app;
```

## @hono/cli 1.0によるサーバーレス検証と差分検知

アプリがまとまったら、`@hono/cli` 1.0 を使って開発サーバーを立ち上げずにルート一覧や一連のリクエストを検証します。すべてのコマンドが構造化された出力を返すため、シェルスクリプトや AI コーディングエージェントからそのまま結果を読めます。

```bash
# 登録されているルート一覧を確認
pnpm exec hono routes

# 複数リクエストを順番にバッチ実行（JSON で一括検証）
pnpm exec hono batch --requests '[
  {"path":"/health"},
  {"path":"/memos"}
]'

# 現在の応答をスナップショット保存し、コード変更後に差分チェック
pnpm exec hono snapshot save
pnpm exec hono diff
```

`hono diff` はリファクタリング前後のステータスコードや JSON レスポンスの違いを即座に検出できるため、Vitest のテストと補完し合う強力な安全網になります。

## AGENTS.mdとhonojs/skillsによるエージェント連携

Hono v5 のテンプレート（`create-hono` v0.20 以降）には、プロジェクト直下へ `AGENTS.md` が同梱されます。さらに公式の Hono Skills を導入すると、エージェントが v4 時代の古い書き方（`hono/cloudflare-workers` や `c.json(undefined)` など）を誤って生成するのを防げます。

```bash
# Hono 公式の Agent Skills を導入
npx skills add honojs/skills
```

```mermaid
flowchart LR
  Doc["AGENTS.md + honojs/skills<br/>v5規約・コマンドを共有"] --> Edit["コード編集"]
  Edit --> Check["tsc --noEmit<br/>vitest run<br/>hono diff"]
  Check -- "NG なら修正" --> Edit
  Check -- "OK" --> Deploy["wrangler deploy"]
```

プロジェクト固有の規約も `AGENTS.md` に短く箇条書きしておくと、人間もエージェントも同じルールで開発できます。

```markdown
## 開発ルール
- Hono v5（ESM 専用・Node.js 22.12+）を使う
- ルートはメソッドチェーンで連結し `AppType` を維持する
- エラーはすべて `{ error: { code, message, details? } }` で返す
- 変更後は `pnpm exec tsc --noEmit`、`pnpm exec vitest run`、`pnpm exec hono diff` を実行する
```

公式ドキュメント自体も `https://hono.dev/llms.txt` や `Accept: text/markdown` ヘッダーによる Markdown 配信に対応しており、最新の仕様を軽量に参照できます。

次章では Hono v4 からの移行を検討している人に向けて、v5 で何が変わったのかを Before / After 形式で網羅的に整理します。
