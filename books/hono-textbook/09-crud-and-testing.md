---
title: "インメモリCRUDとapp.request()テスト"
---

第1部・第2部で、Routing、Request / Response、Middleware、Zod バリデーション、統一エラー設計という API の部品が一通りそろいました。それらをすべて組み合わせて、タスクの CRUD（作成・取得・更新・削除）を完成させます。

さらに同じ章の中で、Vitest と `app.request()` による自動テストを導入します。次章以降でルート分割、3層分離、Cloudflare D1 移行と設計を進化させていくとき、テストの安全網があれば振る舞いを壊していないことを毎回1秒未満で確認できるからです。

## createApp()によるテストしやすいアプリ構成

モジュールのトップレベルにタスク配列と `const app = new Hono()` を直書きすると、テストケース間でデータが残り、テスト順序によって結果が変わってしまいます。アプリ生成を関数 `createApp()` に包めば、テストごとに独立したまっさらなアプリを作れます。

```ts:src/app.ts
import { Hono } from 'hono';
import { AppError } from './errors';
import { errorHandler, notFoundHandler } from './error-handlers';
import { validate } from './lib/validator';
import {
  createTaskSchema,
  taskParamSchema,
  updateTaskSchema,
} from './schemas/task';

export type Task = {
  id: string;
  title: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
};

export const createApp = () => {
  const tasks = new Map<string, Task>();
  const app = new Hono();

  app.notFound(notFoundHandler);
  app.onError(errorHandler);

  app.get('/health', (c) => c.json({ ok: true }));

  app.get('/tasks', (c) => {
    return c.json({ tasks: [...tasks.values()] });
  });

  app.post('/tasks', validate('json', createTaskSchema), (c) => {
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
  });

  app.get('/tasks/:id', validate('param', taskParamSchema), (c) => {
    const { id } = c.req.valid('param');
    const task = tasks.get(id);

    if (!task) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
    }
    return c.json({ task });
  });

  app.patch(
    '/tasks/:id',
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
  );

  app.delete('/tasks/:id', validate('param', taskParamSchema), (c) => {
    const { id } = c.req.valid('param');

    if (!tasks.delete(id)) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
    }
    return c.body(null, 204);
  });

  return app;
};
```

エントリーポイント `src/index.ts` は `createApp()` を呼び出してエクスポートするだけの薄いファイルにします。

```ts:src/index.ts
import { createApp } from './app';

export const app = createApp();
export default app;
```

## CRUDのステータスコード設計

| 操作 | メソッド・パス | 成功時 | 代表的な失敗 |
|---|---|---:|---|
| 一覧取得 | `GET /tasks` | `200` | — |
| 作成 | `POST /tasks` | `201` | `422`（入力不正） |
| 詳細取得 | `GET /tasks/:id` | `200` | `404`（`TASK_NOT_FOUND`） |
| 部分更新 | `PATCH /tasks/:id` | `200` | `404` / `422` |
| 削除 | `DELETE /tasks/:id` | `204` | `404` |

削除時に `c.body(null, 204)` を返すことで、レスポンスボディのない `204 No Content` を返せます。

## app.request()によるインメモリテスト

多くのフレームワークではテスト用に HTTP サーバーを起動し、ポートを空ける必要があります。Hono は Web 標準の `Request` / `Response` をそのまま扱うため、`app.request()` を呼ぶだけでメモリ上でフルスタック（Routing → Middleware → Validator → Handler → `onError`）を実行できます。

```mermaid
flowchart LR
  Test["Vitest テストケース"] -->|"app.request('/tasks', { method: 'POST', ... })"| App["Hono App<br/>(Middleware / Validator / Handler / onError)"]
  App -->|"Web標準 Response"| Assert["expect(res.status) / await res.json()"]
```

Vitest を導入し、`package.json` にテストスクリプトを追加します。

```sh
pnpm add -D vitest
```

```json:package.json
{
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

## 正常系と異常系のテスト

`test/tasks.test.ts` を作成し、作成・取得・更新・削除の一連の流れと、バリデーションエラー・404 エラーを検証します。

```ts:test/tasks.test.ts
import { describe, expect, test } from 'vitest';
import { createApp } from '../src/app';

describe('Tasks CRUD API', () => {
  test('タスクの作成・取得・更新・削除ができる', async () => {
    const app = createApp();

    // 1. 作成
    const createRes = await app.request('/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'テストを書く' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      task: { id: string; title: string; completed: boolean };
    };
    expect(created.task.title).toBe('テストを書く');
    expect(created.task.completed).toBe(false);

    const id = created.task.id;

    // 2. 更新
    const patchRes = await app.request(`/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: true }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as {
      task: { completed: boolean };
    };
    expect(updated.task.completed).toBe(true);

    // 3. 削除
    const deleteRes = await app.request(`/tasks/${id}`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(204);

    // 4. 削除後は 404
    const getRes = await app.request(`/tasks/${id}`);
    expect(getRes.status).toBe(404);
    const errorBody = (await getRes.json()) as {
      error: { code: string };
    };
    expect(errorBody.error.code).toBe('TASK_NOT_FOUND');
  });

  test('titleが空文字なら 422 VALIDATION_ERROR を返す', async () => {
    const app = createApp();

    const res = await app.request('/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error: { code: string; details: { path: string }[] };
    };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details[0]?.path).toBe('title');
  });
});
```

`pnpm test` を実行すると、すべてのテストが数百ミリ秒で完了します。手元から一連のシナリオを素早く試したいときは、Hono CLI の `hono batch` も使えます（第22章で詳しく扱います）。

次章ではルートが増えても型推論を壊さずにファイルを分割する設計と、Hono v5 で追加された新しいハンドラー定義 `defineHandler()` を学びます。
