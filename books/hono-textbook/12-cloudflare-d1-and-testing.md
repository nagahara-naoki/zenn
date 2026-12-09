---
title: "Cloudflare D1による永続化とWorkersテスト"
---

ここまでインメモリの `Map` にタスクを保存してきましたが、Worker が再起動するとデータはすべて消えてしまいます。Cloudflare Workers からネイティブに使える SQLite ベースのデータベース **Cloudflare D1** を導入し、前章で用意した `TaskRepository` の実装を差し替えます。

あわせて、D1 の SQL が正しく動くことを検証するために **`@cloudflare/vitest-pool-workers`** を使った Workers ランタイム上での統合テストも整えます。

## D1の接続モデルとwrangler.jsonc設定

Cloudflare Workers では接続文字列やパスワードをアプリから直接管理せず、Binding（`c.env.DB`）として D1 データベースを受け取ります。

```mermaid
flowchart LR
  Config["wrangler.jsonc<br/>binding: 'DB'"] --> Runtime["Cloudflare Workers<br/>(c.env.DB)"]
  Runtime --> Route["Handler<br/>createD1TaskRepository(c.env.DB)"]
  Route --> Service["TaskService<br/>(前章から変更なし)"]
  Service --> D1Repo["D1TaskRepository<br/>Parameterized SQL"]
  D1Repo --> DB[("Cloudflare D1<br/>(SQLite)")]
```

まず Wrangler で D1 データベースを作成します。

```sh
pnpm wrangler d1 create hono-task-api-db
```

出力された `database_id` を `wrangler.jsonc` に追記します。

```jsonc:wrangler.jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "hono-task-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "hono-task-api-db",
      "database_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
      "migrations_dir": "migrations"
    }
  ]
}
```

設定を書いたら、型定義を生成します。Hono 組み込みの `Env` 型との名前衝突を避けるため、`--env-interface CloudflareBindings` を指定するのが Hono 公式の推奨手順です。

```sh
pnpm cf-typegen
# 内部では wrangler types --env-interface CloudflareBindings を実行
```

これで `worker-configuration.d.ts` が生成され、`CloudflareBindings` 型に `DB: D1Database` が自動定義されます。

## マイグレーションによるテーブル作成

SQLite には専用の真偽値型がないため、`completed` は `INTEGER`（`0` または `1`）で保存し、Repository の境界で `boolean` へ変換します。

```sh
pnpm wrangler d1 migrations create hono-task-api-db create_tasks
```

生成された `migrations/0001_create_tasks.sql` にテーブル定義を書きます。

```sql:migrations/0001_create_tasks.sql
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_created_at ON tasks (created_at DESC);
```

ローカル開発用の D1 へマイグレーションを適用します。

```sh
pnpm wrangler d1 migrations apply hono-task-api-db --local
```

## D1TaskRepositoryの実装

SQL インジェクションを防ぐため、すべての値はプレースホルダー（`?`）と `.bind(...)` で渡します。また、DB のスネークケース（`created_at`）からドメインのキャメルケース（`createdAt`）への変換も Repository に閉じ込めます。

```ts:src/repositories/d1-task-repository.ts
import type { Task } from '../types/task';
import type { TaskRepository } from './task-repository';

type TaskRow = {
  id: string;
  title: string;
  completed: number;
  created_at: string;
  updated_at: string;
};

const toTask = (row: TaskRow): Task => ({
  id: row.id,
  title: row.title,
  completed: row.completed === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const createD1TaskRepository = (db: D1Database): TaskRepository => {
  return {
    async findAll() {
      const { results } = await db
        .prepare(
          'SELECT id, title, completed, created_at, updated_at FROM tasks ORDER BY created_at DESC',
        )
        .all<TaskRow>();
      return results.map(toTask);
    },

    async findById(id) {
      const row = await db
        .prepare(
          'SELECT id, title, completed, created_at, updated_at FROM tasks WHERE id = ?',
        )
        .bind(id)
        .first<TaskRow>();
      return row ? toTask(row) : null;
    },

    async create(record) {
      await db
        .prepare(
          'INSERT INTO tasks (id, title, completed, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(
          record.id,
          record.title,
          record.completed ? 1 : 0,
          record.createdAt,
          record.updatedAt,
        )
        .run();
      return record;
    },

    async update(id, patch) {
      const current = await this.findById(id);
      if (!current) return null;

      const next: Task = {
        ...current,
        title: patch.title ?? current.title,
        completed: patch.completed ?? current.completed,
        updatedAt: patch.updatedAt,
      };

      await db
        .prepare(
          'UPDATE tasks SET title = ?, completed = ?, updated_at = ? WHERE id = ?',
        )
        .bind(next.title, next.completed ? 1 : 0, next.updatedAt, id)
        .run();

      return next;
    },

    async delete(id) {
      const result = await db
        .prepare('DELETE FROM tasks WHERE id = ?')
        .bind(id)
        .run();
      return (result.meta.changes ?? 0) > 0;
    },
  };
};
```

`TaskService` は1行も変えていません。ルート側で `c.env.DB` から Repository を生成して渡すだけで、アプリ全体が D1 で動き始めます。

```ts:src/routes/tasks.ts
export type AppEnv = {
  Bindings: CloudflareBindings;
};

export const tasksRoute = new Hono<AppEnv>()
  .get('/', async (c) => {
    const service = createTaskService(createD1TaskRepository(c.env.DB));
    const tasks = await service.list();
    return c.json({ tasks });
  });
// 他のルートも同様に c.env.DB から service を生成する
```

Hono CLI は `wrangler.jsonc` を自動認識し、ローカルの D1 バインディングを `c.env.DB` に接続した状態で実行できます。

```sh
pnpm hono request /tasks -X POST -d '{"title":"D1に保存する"}'
pnpm hono request /tasks
```

## Workers環境でのD1テスト

SQL の構文ミスや `CHECK` 制約、インデックスの動作はインメモリ Fake では検証できません。Cloudflare 公式の `@cloudflare/vitest-pool-workers` を使うと、ローカルの Workers ランタイム上で本物の SQLite（D1）を使ったテストを実行できます。

```sh
pnpm add -D @cloudflare/vitest-pool-workers
```

`vitest.workers.config.ts` を用意し、高速な単体テスト（Node.js）と D1 統合テスト（Workers）を分けて実行できるようにします。

```ts:vitest.workers.config.ts
import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
    }),
  ],
  test: {
    include: ['test/**/*.workers.test.ts'],
  },
});
```

`cloudflare:test` から取得できる `env.DB` を使い、テスト内でテーブルを初期化して `D1TaskRepository` を検証します。

```ts:test/d1-task-repository.workers.test.ts
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, test } from 'vitest';
import { createD1TaskRepository } from '../src/repositories/d1-task-repository';

describe('D1TaskRepository', () => {
  beforeEach(async () => {
    await env.DB.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      DELETE FROM tasks;
    `);
  });

  test('タスクをD1へ保存し、取得・更新・削除できる', async () => {
    const repo = createD1TaskRepository(env.DB);
    const now = '2026-12-08T00:00:00.000Z';

    await repo.create({
      id: 'task-1',
      title: 'D1テスト',
      completed: false,
      createdAt: now,
      updatedAt: now,
    });

    const found = await repo.findById('task-1');
    expect(found?.title).toBe('D1テスト');
    expect(found?.completed).toBe(false);

    const updated = await repo.update('task-1', {
      completed: true,
      updatedAt: '2026-12-08T01:00:00.000Z',
    });
    expect(updated?.completed).toBe(true);

    expect(await repo.delete('task-1')).toBe(true);
    expect(await repo.findById('task-1')).toBeNull();
  });
});
```

単体テストは `pnpm test`、Workers + D1 テストは `pnpm vitest run --config vitest.workers.config.ts` と使い分けることで、速さと本番に近い信頼性を両立できます。

ここから第4部に入ります。次章では実務のリスト API に欠かせない検索・絞り込み・並び替え・ページネーションを実装します。
