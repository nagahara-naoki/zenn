---
title: "ルート分割・型推論・defineHandler"
---

エンドポイントが増えるにつれ、`src/app.ts` 1ファイルにすべてのルートを書くと見通しが悪くなります。機能単位（`auth`、`me`、`tasks` など）でファイルを分けたくなるのは自然な流れです。

ただし Hono ではルートの分け方ひとつで TypeScript の型推論（Hono RPC や `testClient()`）が効くかどうかが決まります。型推論を保つ分割パターンと、Hono v5 で追加された `hono/handler`（`defineHandler()`）の使いどころを整理します。

## メソッドチェーンとapp.route()による型合成

次の2つの書き方は、実行時の動作はまったく同じですが、TypeScript が推論する `typeof app` の型が大きく異なります。

```ts
// ❌ 変数を分けて登録すると、ルート型が app に蓄積されない
const app = new Hono();
app.get('/health', (c) => c.json({ ok: true }));
app.get('/tasks', (c) => c.json({ tasks: [] }));
export type AppType = typeof app; // ルート情報が空になる

// ✅ メソッドチェーンの戻り値をそのまま受けると、全ルートの型が合成される
const app = new Hono()
  .get('/health', (c) => c.json({ ok: true }))
  .get('/tasks', (c) => c.json({ tasks: [] }));
export type AppType = typeof app; // GET /health と GET /tasks の型を持つ
```

ファイルを分割するときも原則は同じです。**子ルート側で `new Hono()` をチェーン定義してエクスポートし、親アプリ側で `.route('/tasks', tasksRoute)` とチェーン接続**します。

```mermaid
flowchart LR
  R1["src/routes/tasks.ts<br/>export const tasksRoute = new Hono()<br/>  .get(...) .post(...)"] --> App
  R2["src/routes/auth.ts<br/>export const authRoute = new Hono()<br/>  .post(...)"] --> App
  App["src/app.ts<br/>new Hono()<br/>  .route('/tasks', tasksRoute)<br/>  .route('/auth', authRoute)"] --> Type["export type AppType = typeof app<br/>(RPC / testClient へ伝播)"]
```

## 子ルートの分割実装

タスク関連のルートを `src/routes/tasks.ts` へ切り出します。パスは親の `.route('/tasks', ...)` に任せるため、子ルートでは `'/'` と `'/:id'` の相対パスを書きます。

```ts:src/routes/tasks.ts
import { Hono } from 'hono';
import { AppError } from '../errors';
import { validate } from '../lib/validator';
import {
  createTaskSchema,
  taskParamSchema,
  updateTaskSchema,
} from '../schemas/task';
import type { Task } from '../types/task';

export const createTasksRoute = (tasks: Map<string, Task>) => {
  return new Hono()
    .get('/', (c) => {
      return c.json({ tasks: [...tasks.values()] });
    })
    .post('/', validate('json', createTaskSchema), (c) => {
      const input = c.req.valid('json');
      const now = new Date().toISOString();
      const task: Task = {
        id: crypto.randomUUID(),
        title: input.title,
        completed: false,
        createdAt: now,
        updatedAt: now,
      };
      tasks.set(task.id, task);
      return c.json({ task }, 201);
    })
    .get('/:id', validate('param', taskParamSchema), (c) => {
      const { id } = c.req.valid('param');
      const task = tasks.get(id);
      if (!task) {
        throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      }
      return c.json({ task });
    })
    .patch(
      '/:id',
      validate('param', taskParamSchema),
      validate('json', updateTaskSchema),
      (c) => {
        const { id } = c.req.valid('param');
        const input = c.req.valid('json');
        const existing = tasks.get(id);
        if (!existing) {
          throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
        }
        const updated: Task = {
          ...existing,
          title: input.title ?? existing.title,
          completed: input.completed ?? existing.completed,
          updatedAt: new Date().toISOString(),
        };
        tasks.set(id, updated);
        return c.json({ task: updated });
      },
    )
    .delete('/:id', validate('param', taskParamSchema), (c) => {
      const { id } = c.req.valid('param');
      if (!tasks.delete(id)) {
        throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      }
      return c.body(null, 204);
    });
};
```

親の `src/app.ts` では `.route()` をチェーンして `AppType` をエクスポートします。

```ts:src/app.ts
import { Hono } from 'hono';
import { errorHandler, notFoundHandler } from './error-handlers';
import { createTasksRoute } from './routes/tasks';
import type { Task } from './types/task';

export const createApp = () => {
  const tasks = new Map<string, Task>();

  const app = new Hono()
    .get('/health', (c) => c.json({ ok: true }))
    .route('/tasks', createTasksRoute(tasks));

  app.notFound(notFoundHandler);
  app.onError(errorHandler);

  return app;
};

export type AppType = ReturnType<typeof createApp>;
```

ここで第9章で作った `pnpm test` をそのまま走らせ、1文字もテストを変えずにすべて通ることを確認します。テストを先に書いた効果です。

## Handlerを切り出す2つの選択肢

Hono 公式の設計指針では Ruby on Rails や NestJS のような Controller クラスを無理に作らないことが推奨されています。`c.req.valid()` やパスパラメータの型はルート定義の直下に Handler を置いたほうが最も素直に推論されるからです。

それでも Handler を外へ切り出したい場合は、用途に応じて2つのヘルパーがあります。

### 1. `createFactory()`（`hono/factory`・安定版）

`Env` を共有しながら、型付きの Handler 配列や Middleware を作れます。

```ts
import { createFactory } from 'hono/factory';
import type { AppEnv } from '../types';

const factory = createFactory<AppEnv>();

export const getHealthHandlers = factory.createHandlers((c) => {
  return c.json({ ok: true, requestId: c.var.requestId });
});

// 登録側ではスプレッド展開して渡す
app.get('/health', ...getHealthHandlers);
```

### 2. Hono v5の`defineHandler()`（`hono/handler`・Experimental）

Hono v5 ではスタンドアロンな Handler 定義のための新エントリーポイント **`hono/handler`**（`defineHandler()`、`defineMiddleware()`、`composeHandlers()`）が追加されました。

```ts
import { Hono } from 'hono';
import { defineHandler } from 'hono/handler';
import { z } from 'zod';

const createTaskHandler = defineHandler({
  json: z.object({ title: z.string().min(1) }),
  response: z.object({ id: z.string(), title: z.string() }),
})(async (c, { json }) => {
  c.status(201);
  return { id: crypto.randomUUID(), title: json.title };
});

const app = new Hono().post('/tasks', createTaskHandler);
```

`defineHandler()` には v5 ならではの3つの特徴があります。

- オブジェクトを `return` すれば JSON、文字列や JSX なら HTML、`null` / `undefined` なら `204 No Content` に自動変換されます。
- 追加の Validator パッケージなしで Standard Schema を直接渡し、リクエスト（`param`, `query`, `json`, `form`, `header`, `cookie`, `body`）だけでなくレスポンス（`response`）まで一括検証できます（入力不正は `400`、レスポンス不一致は `500` の `HTTPException` として `onError` へ渡ります）。
- 同じデータ取得 Handler に `.respondWith((c, value) => c.html(...))` を繋ぐと、JSON API と HTML ページでロジックを共有できます。

:::message
`hono/handler` は Hono v5.0 時点で Experimental（実験的機能）です。また、`c.status(201)` のステータスコードは RPC クライアントの型に含まれないため、ステータスコードまで型推論させたい場合は従来通り `c.json(..., 201)` を返します。本書の本編では安定版のチェーン記法＋`zValidator` を軸に進め、プロジェクトの特性に応じて `defineHandler()` を選べる状態をゴールにします。
:::

次章では Handler が肥大化するのを防ぎ、インメモリから Cloudflare D1 へスムーズに移行するための Handler・Service・Repository の3層分離を設計します。
