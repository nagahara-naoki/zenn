---
title: "Handler・Service・Repositoryの責務分離"
---

第10章でルートを別ファイルへ分けましたが、まだタスクのデータ操作（`Map` の読み書きや存在確認）が Handler の中に直接書かれています。このまま次章で Cloudflare D1（SQL）を導入すると、Handler が HTTP の解釈・業務ルール・SQL クエリのすべてを抱え込んでしまいます。

アプリケーションを **Handler・Service・Repository** の3層に分け、データ保存先を差し替えても業務ルールとテストが壊れない構造を作ります。

## 3層の役割と依存の向き

責務分離で最も大切なのは、各層が参照する対象を一方通行にそろえることです。

```mermaid
flowchart LR
  HTTP["HTTP Request / Response"] --> Handler["Handler (routes/)<br/>c.req / c.json の変換だけ"]
  Handler --> Service["Service (services/)<br/>業務ルール・AppError送出<br/>HonoのContextに依存しない"]
  Service --> Repo["TaskRepository (interface)<br/>データ操作の契約"]
  Fake["InMemoryTaskRepository<br/>高速テスト・開発用"] -. "implements" .-> Repo
  D1["D1TaskRepository (次章)<br/>Cloudflare D1 / SQL"] -. "implements" .-> Repo
```

| 層 | 扱う対象 | 依存させない対象 |
|---|---|---|
| Handler | `Context`、`c.req.valid()`、`c.json()`、Service | SQL、`D1Database`、業務ルールの細部 |
| Service | ドメイン型、`AppError`、Repository インターフェース | `Context`、HTTP ステータス、SQL 方言 |
| Repository | 永続化先（`Map` や `D1Database`）の読み書き | HTTP、認証ヘッダー、レスポンス JSON の形 |

たとえば Service の引数に `c: Context` を渡してしまうと、Service 単体のテストをするためだけに Hono のモックが必要になり、分離した意味が薄れます。Service は普通の TypeScript 関数として書きます。

## Repositoryインターフェースの定義

保存先の中身を抽象化する `TaskRepository` 型と、インメモリ実装を `src/repositories/task-repository.ts` に定義します。

```ts:src/repositories/task-repository.ts
import type { Task } from '../types/task';

export type NewTaskRecord = {
  id: string;
  title: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
};

export type UpdateTaskRecord = {
  title?: string;
  completed?: boolean;
  updatedAt: string;
};

export type TaskRepository = {
  findAll: () => Promise<Task[]>;
  findById: (id: string) => Promise<Task | null>;
  create: (record: NewTaskRecord) => Promise<Task>;
  update: (id: string, patch: UpdateTaskRecord) => Promise<Task | null>;
  delete: (id: string) => Promise<boolean>;
};

export const createInMemoryTaskRepository = (): TaskRepository => {
  const store = new Map<string, Task>();

  return {
    async findAll() {
      return [...store.values()];
    },
    async findById(id) {
      return store.get(id) ?? null;
    },
    async create(record) {
      store.set(record.id, record);
      return record;
    },
    async update(id, patch) {
      const current = store.get(id);
      if (!current) return null;

      const updated: Task = {
        ...current,
        title: patch.title ?? current.title,
        completed: patch.completed ?? current.completed,
        updatedAt: patch.updatedAt,
      };
      store.set(id, updated);
      return updated;
    },
    async delete(id) {
      return store.delete(id);
    },
  };
};
```

インメモリ実装であってもメソッドを `async`（`Promise` 返し）にしておくのがポイントです。次章で非同期 I/O を伴う D1 実装へ差し替えるとき、Service や Handler の呼び出し側を1行も書き換えずに済みます。

## Serviceによる業務ルールの集約

`src/services/task-service.ts` は `TaskRepository` を引数で受け取り（依存性注入）、ID 発行、タイムスタンプ付与、存在しない場合の `AppError` 送出を担当します。

```ts:src/services/task-service.ts
import { AppError } from '../errors';
import type { TaskRepository } from '../repositories/task-repository';
import type { CreateTaskInput, UpdateTaskInput } from '../schemas/task';

export const createTaskService = (repo: TaskRepository) => {
  return {
    list() {
      return repo.findAll();
    },

    async getById(id: string) {
      const task = await repo.findById(id);
      if (!task) {
        throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      }
      return task;
    },

    create(input: CreateTaskInput) {
      const now = new Date().toISOString();
      return repo.create({
        id: crypto.randomUUID(),
        title: input.title,
        completed: false,
        createdAt: now,
        updatedAt: now,
      });
    },

    async update(id: string, input: UpdateTaskInput) {
      const updated = await repo.update(id, {
        title: input.title,
        completed: input.completed,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) {
        throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      }
      return updated;
    },

    async remove(id: string) {
      const deleted = await repo.delete(id);
      if (!deleted) {
        throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
      }
    },
  };
};

export type TaskService = ReturnType<typeof createTaskService>;
```

## 薄いHandlerの実装

業務ルールを Service へ移したことで、`src/routes/tasks.ts` の各 Handler は入力を受け取り Service を呼んで結果を JSON で返すだけの3〜5行に縮みます。

```ts:src/routes/tasks.ts
import { Hono } from 'hono';
import { validate } from '../lib/validator';
import {
  createTaskSchema,
  taskParamSchema,
  updateTaskSchema,
} from '../schemas/task';
import type { TaskService } from '../services/task-service';

export const createTasksRoute = (getService: () => TaskService) => {
  return new Hono()
    .get('/', async (c) => {
      const tasks = await getService().list();
      return c.json({ tasks });
    })
    .post('/', validate('json', createTaskSchema), async (c) => {
      const task = await getService().create(c.req.valid('json'));
      return c.json({ task }, 201);
    })
    .get('/:id', validate('param', taskParamSchema), async (c) => {
      const { id } = c.req.valid('param');
      const task = await getService().getById(id);
      return c.json({ task });
    })
    .patch(
      '/:id',
      validate('param', taskParamSchema),
      validate('json', updateTaskSchema),
      async (c) => {
        const { id } = c.req.valid('param');
        const task = await getService().update(id, c.req.valid('json'));
        return c.json({ task });
      },
    )
    .delete('/:id', validate('param', taskParamSchema), async (c) => {
      const { id } = c.req.valid('param');
      await getService().remove(id);
      return c.body(null, 204);
    });
};
```

`getService` 関数経由で取得する形にしておくと、次章で `c.env.DB`（リクエストごとに渡される Workers の Binding）から Service を組み立てる構成へ自然に拡張できます。

## Service単体テスト

Service は Hono に一切依存していないため、HTTP リクエストを組み立てずに業務ルールだけを直接テストできます。既存の `app.request()` テストと新しい Service 単体テストの両方が通る状態を保ちます。

```ts:test/task-service.test.ts
import { describe, expect, test } from 'vitest';
import { AppError } from '../src/errors';
import { createInMemoryTaskRepository } from '../src/repositories/task-repository';
import { createTaskService } from '../src/services/task-service';

describe('TaskService', () => {
  test('存在しないIDの更新は TASK_NOT_FOUND を投げる', async () => {
    const service = createTaskService(createInMemoryTaskRepository());

    await expect(
      service.update('missing-id', { completed: true }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'TASK_NOT_FOUND',
    } satisfies Partial<AppError>);
  });
});
```

次章では `D1TaskRepository` を実装してデータを SQLite（Cloudflare D1）へ永続化し、Workers ランタイムに近い環境でテストする方法を学びます。
