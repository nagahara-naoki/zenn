---
title: "検索・絞り込み・並び替え・ページネーション"
---

タスクが数件のうちは `SELECT * FROM tasks` で全件返しても問題ありません。しかし件数が数百・数千に増えると、全件取得はレスポンスサイズ・メモリ・UI 描画のすべてを圧迫します。

`GET /tasks` に検索（`q`）・絞り込み（`completed`）・並び替え（`sort` / `order`）・ページネーション（`limit` / `offset`）を安全に組み込みます。

## クエリパラメータからレスポンスまでの流れ

クエリ文字列は常に文字列かつ未検証の外部入力として届きます。SQL に直接埋め込む前に、Zod スキーマで型変換と上限チェックを行い、並び替えカラムはホワイトリストで制御します。

```mermaid
flowchart LR
  Query["GET /tasks?q=hono&completed=false&sort=createdAt&limit=20"] --> Zod["Zod スキーマ<br/>coerce・上限・enum検証"]
  Zod --> Service["TaskService<br/>検索条件をそのまま渡す"]
  Service --> Repo["D1TaskRepository<br/>WHERE(bind) + ホワイトリスト ORDER BY"]
  Repo --> Res["200 OK<br/>{ tasks: [...], meta: { total, limit, offset, hasMore } }"]
```

## Zodによるクエリスキーマ定義

`limit` に上限を設けないと、`?limit=999999` のようなリクエストで DoS に近い負荷が掛かります。`sort` と `order` は `z.enum()` で許可する値だけを厳格に列挙します。

```ts:src/schemas/task.ts
export const listTasksQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  completed: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  sort: z.enum(['createdAt', 'updatedAt', 'title']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
```

`completed` に `z.coerce.boolean()` を使わず `z.enum(['true', 'false'])` を使っているのは実務上の見落としやすい挙動を避けるためです。JavaScript では `Boolean("false")` が `true` になるため、`z.coerce.boolean()` だと `?completed=false` が `true` に化けてしまいます。

## meta付き一覧レスポンス

一覧 API は配列だけを返す設計と異なり、ページネーション用の `meta` を併設しておくと、後からフロントエンドで「次へ」ボタンや総件数表示を足しても破壊的変更になりません。

```ts:src/types/task.ts
export type TaskListResult = {
  tasks: Task[];
  meta: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
};
```

## D1での動的条件とORDER BYの組み立て

SQL のプレースホルダー（`?`）は値にしか使えず、**カラム名や `ASC` / `DESC` には使えません**。そのため、並び替えだけは Zod で検証した enum 値から固定文字列マップへ変換します。

```ts:src/repositories/d1-task-repository.ts
import type { ListTasksQuery } from '../schemas/task';
import type { TaskListResult } from '../types/task';

const SORT_COLUMN_MAP = {
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  title: 'title',
} as const satisfies Record<ListTasksQuery['sort'], string>;

const SORT_ORDER_MAP = {
  asc: 'ASC',
  desc: 'DESC',
} as const satisfies Record<ListTasksQuery['order'], string>;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');
```

このマップを使って `findMany(query)` を実装します。`LIKE` 検索では `%` や `_` がワイルドカードとして解釈されるため、`escapeLike()` と `ESCAPE '\'` を組み合わせます。

```ts
async findMany(query: ListTasksQuery): Promise<TaskListResult> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.completed !== undefined) {
    conditions.push('completed = ?');
    params.push(query.completed ? 1 : 0);
  }

  if (query.q) {
    conditions.push("title LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(query.q)}%`);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortColumn = SORT_COLUMN_MAP[query.sort];
  const sortOrder = SORT_ORDER_MAP[query.order];

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM tasks ${whereClause}`)
    .bind(...params)
    .first<{ total: number }>();

  const total = Number(countRow?.total ?? 0);

  const { results } = await db
    .prepare(
      `SELECT id, title, completed, created_at, updated_at
       FROM tasks
       ${whereClause}
       ORDER BY ${sortColumn} ${sortOrder}, id ASC
       LIMIT ? OFFSET ?`,
    )
    .bind(...params, query.limit, query.offset)
    .all<TaskRow>();

  return {
    tasks: results.map(toTask),
    meta: {
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + results.length < total,
    },
  };
}
```

`ORDER BY ${sortColumn} ${sortOrder}, id ASC` のように第2ソートキーへ一意な `id` を添えておくと、同じタイムスタンプを持つタスク同士の並び順がページをまたいで入れ替わるのを防げます。

## ルートへの組み込みと動作確認

Handler 側は `validate('query', listTasksQuerySchema)` を挟むだけで済みます。

```ts
.get('/', validate('query', listTasksQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const service = createTaskService(createD1TaskRepository(c.env.DB));
  const result = await service.list(query);
  return c.json(result);
})
```

Hono CLI で検索・絞り込み・異常値（`limit=999`）の動きをまとめて確認できます。

```sh
pnpm hono request "/tasks?completed=false&q=D1&limit=10&offset=0"
pnpm hono request "/tasks?limit=999" # 422 VALIDATION_ERROR
```

:::message
データ件数が数万件を超えるような大規模コレクションでは、`OFFSET` が大きくなるほど DB が読み捨てる行数が増えて遅くなります。その場合は最後の要素の `(createdAt, id)` を基準にする Cursor ベースページネーションへ切り替える方法が標準的です。
:::

次章では今の「誰でも全タスクを見られる状態」を脱し、ユーザー認証と JWT の発行・検証を実装します。
