---
title: "認可とAPIセキュリティ"
---

前章でログインしているユーザー（`c.var.currentUser`）を特定する認証が完成しました。しかし認証だけではユーザー A がユーザー B のタスク ID を指定して `PATCH /tasks/:id` や `DELETE /tasks/:id` を実行できてしまいます。

誰がどの操作を行ってよいかを制御する **認可（Authorization）** を実装し、さらに本番運用に欠かせない API セキュリティの基本（CORS、セキュリティヘッダー、ボディサイズ制限、シークレット管理）を整理します。

## 認証（401）と認可（403）の二段構え

認証と認可は役割が異なり、返す HTTP ステータスコードも分かれます。

```mermaid
flowchart TD
  Req["HTTP Request"] --> Auth{"1. 認証チェック (requireAuth)<br/>有効なJWTがあるか?"}
  Auth -->|"No"| E401["401 UNAUTHORIZED<br/>ログインが必要・トークン無効"]
  Auth -->|"Yes (currentUser確定)"| Authz{"2. 認可チェック<br/>所有者か / 必要なロールを持つか?"}
  Authz -->|"No"| E403["403 FORBIDDEN<br/>(存在秘匿が必要な場合は 404)"]
  Authz -->|"Yes"| OK["業務処理を実行 → 200 / 201 / 204"]
```

- 認証（Authentication）：あなたは誰か（失敗時は `401 Unauthorized`）
- 認可（Authorization）：あなたはこのリソースを操作してよいか（失敗時は `403 Forbidden`。他人のリソースの存在自体を悟らせたくない場合は `404 Not Found`）

## tasksテーブルのユーザー分離

タスクと所有者を結びつけるため、`tasks` テーブルに `user_id` カラムを追加します。

```sql:migrations/0003_add_user_id_to_tasks.sql
ALTER TABLE tasks ADD COLUMN user_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_tasks_user_id_created_at
  ON tasks (user_id, created_at DESC);
```

一覧取得（`GET /tasks`）では必ず `WHERE user_id = ?` を条件に含め、自分のタスクだけを返します。クライアントから送られた `userId` クエリは信用せず、所有者 ID は必ず認証済みコンテキスト `c.var.currentUser.id` から渡します。

## Service層での所有者チェック

詳細取得・更新・削除では対象タスクの `task.userId` が操作ユーザーと一致するか（または管理者ロールか）を `TaskService` で検証します。

```ts:src/services/task-service.ts
import { AppError } from '../errors';
import type { User } from '../types/user';

const assertCanAccessTask = (task: Task, actor: User) => {
  if (actor.role === 'admin') return;
  if (task.userId !== actor.id) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this task');
  }
};
```

このチェックを `getById`、`update`、`remove` のすべてに適用します。

```ts
async getById(id: string, actor: User) {
  const task = await repo.findById(id);
  if (!task) {
    throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
  }
  assertCanAccessTask(task, actor);
  return task;
}
```

:::message
ID に UUID を使っていても、他人の ID を指定したときに `403` を返すとその ID が実在すること自体が推測されます。高い秘匿性が求められる API では、Repository 段階で `WHERE id = ? AND user_id = ?` と絞り込み、見つからなければ一律 `404 TASK_NOT_FOUND` を返す設計も有力です。本書ではテストと学習のわかりやすさのため、所有者違反を `403 FORBIDDEN` として明示的に扱います。
:::

## ロールベース認可（RBAC）のMiddleware

管理者専用エンドポイントのようにルート単位でロールを制限したい場合は、再利用できる Middleware ファクトリを用意します。

```ts:src/middleware/require-role.ts
import { createMiddleware } from 'hono/factory';
import { AppError } from '../errors';
import type { AppEnv } from '../types/env';
import type { UserRole } from '../types/user';

export const requireRole = (...allowedRoles: UserRole[]) => {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = c.var.currentUser;
    if (!allowedRoles.includes(user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions');
    }
    await next();
  });
};
```

`requireAuth` の後ろに並べて登録するだけで、認証とロール認可を宣言的に組み合わせられます。

```ts
app.get('/admin/stats', requireAuth, requireRole('admin'), (c) => {
  return c.json({ ok: true });
});
```

## APIを守るセキュリティ対策

認証・認可に加えて、Hono の組み込み Middleware と運用設定で防御線を整えます。

### 1. CORSの許可オリジン明示

`origin: '*'` と `credentials: true` の併用はブラウザ仕様上もセキュリティ上も危険です。許可するフロントエンドのオリジンを環境変数から明示します。

```ts
app.use('/api/*', (c, next) => {
  const allowed = c.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim());
  const middleware = cors({
    origin: (origin) => (allowed.includes(origin) ? origin : ''),
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  });
  return middleware(c, next);
});
```

### 2. セキュリティヘッダーとリクエストサイズ上限

`secureHeaders()` と `bodyLimit()` をグローバルに適用します。`bodyLimit` の超過時は統一エラー形式の `413` を返します。

```ts
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { createErrorResponse } from './errors';

app.use('*', secureHeaders());
app.use(
  '*',
  bodyLimit({
    maxSize: 64 * 1024, // 64KB
    onError: (c) =>
      c.json(
        createErrorResponse('HTTP_ERROR', 'Request body too large'),
        413,
      ),
  }),
);
```

### 3. Cookie認証時のCSRF対策

本書の API は `Authorization: Bearer` ヘッダーを使うためブラウザによる自動送信（CSRF）を受けにくい構造ですが、Cookie ベースのセッションやトークン認証を併用する場合は Hono 組み込みの `csrf()` Middleware（`hono/csrf`）と `SameSite=Lax` / `Strict` 属性を必ず組み合わせます。

### 4. レート制限とSecrets管理

`/auth/login` のような認証エンドポイントは総当たり攻撃の対象になるため、本番環境では Cloudflare WAF / Rate Limiting Rules などで試行回数を制限します。また、`JWT_SECRET` などの秘密値はコードや `wrangler.jsonc` にコミットせず `wrangler secret put` で管理し、`.dev.vars` は `.gitignore` に登録します。

ここから最終の第5部に入ります。次章ではここまで作った型安全なサーバー定義をクライアントとテストへそのまま共有する Hono RPC と `testClient()` を学びます。
