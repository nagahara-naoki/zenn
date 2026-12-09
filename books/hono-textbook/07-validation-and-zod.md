---
title: "実行時バリデーションとZod"
---

第5章で見たとおり、Hono v5 の `c.req.json()` は `Promise<unknown>` を返します。TypeScript の型はコンパイル時にしか存在せず、実行時にクライアントがどんな JSON を送ってくるかは保証できないからです。

コンパイル時の型と実行時バリデーションの境界を明確にし、**Zod** と **`@hono/zod-validator`** を使って検証と型推論を1か所に統一する方法を学びます。

## TypeScriptの型と外部入力の境界

型アサーション（`as`）や型引数で `c.req.json<CreateTaskInput>()` と書いても、それは開発者が TypeScript に型を宣言しただけです。クライアントが `{ "title": 123 }` や `{}` を送ってくれば、実行時にそのまま通過し、思わぬ箇所で例外が起きます。

```mermaid
flowchart LR
  Input["外部入力 (unknown)<br/>JSON / Query / Param / Header"] --> Boundary["Validator 境界<br/>Zod スキーマで実行時検証"]
  Boundary -->|"検証失敗"| Err["422 Validation Error<br/>統一エラーJSONを返す"]
  Boundary -->|"検証成功"| Valid["c.req.valid(...)<br/>実行時保証 ＋ TypeScript型"]
  Valid --> Handler["Handler / Service<br/>安全な型として扱う"]
```

API 設計では境界で1回だけ検証し、その内側では検証済みの型だけを扱います。Hono には薄い組み込みの `validator()`（`hono/validator`）がありますが、項目が増えると手書きの `typeof` チェックが煩雑になります。そこで実務ではスキーマ定義から検証と TypeScript 型を同時生成できる Zod を組み合わせます。

## Zodと@hono/zod-validatorの導入

必要なパッケージをインストールします。

```sh
pnpm add zod @hono/zod-validator
```

タスクの作成・更新・パスパラメータに使うスキーマを `src/schemas/task.ts` にまとめます。

```ts:src/schemas/task.ts
import { z } from 'zod';

export const taskParamSchema = z.object({
  id: z.string().min(1, 'Task id is required'),
});

export const createTaskSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Title is required')
    .max(100, 'Title must be 100 characters or less'),
});

export const updateTaskSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Title is required')
      .max(100, 'Title must be 100 characters or less')
      .optional(),
    completed: z.boolean().optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.completed !== undefined,
    { message: 'At least one field must be provided' },
  );

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
```

`z.infer<typeof ...>` を使うことで、スキーマと TypeScript の型定義の二重管理をなくせます。`trim()` を入れておけば、空白だけのタイトルも `min(1)` で確実に弾けます。

## zValidatorによるルート検証

`zValidator(target, schema)` は Middleware としてルートの途中に差し込みます。検証に通った値だけは後続の Handler から `c.req.valid(target)` で型付きのまま取り出せます。

```ts
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { createTaskSchema, taskParamSchema, updateTaskSchema } from './schemas/task';

const app = new Hono();

app.post('/tasks', zValidator('json', createTaskSchema), (c) => {
  const input = c.req.valid('json'); // { title: string }
  return c.json({ input }, 201);
});

app.patch(
  '/tasks/:id',
  zValidator('param', taskParamSchema),
  zValidator('json', updateTaskSchema),
  (c) => {
    const { id } = c.req.valid('param'); // { id: string }
    const input = c.req.valid('json');   // { title?: string; completed?: boolean }
    return c.json({ id, input });
  },
);
```

`zValidator` がサポートする対象（`target`）は次の6種類です。

| `target` | 検証対象 | 実務での注意点 |
|---|---|---|
| `'json'` | JSON ボディ | リクエストに `Content-Type: application/json` が必要 |
| `'query'` | クエリ文字列 | 値はすべて文字列で届くため、数値は `z.coerce.number()` で変換する |
| `'param'` | パスパラメータ | ルート定義の `:id` とキー名を一致させる |
| `'form'` | フォームデータ | `application/x-www-form-urlencoded` / `multipart/form-data` |
| `'header'` | リクエストヘッダー | キー名は必ず小文字で定義する（例：`idempotency-key`） |
| `'cookie'` | Cookie | 値が存在しない場合は `optional()` にする |

:::message
`zValidator('json', ...)` をテストするときに `Content-Type: application/json` ヘッダーを付け忘れると、ボディがパースされず空オブジェクト `{}` として検証されます。テストでも必ず `Content-Type` を明示します。
:::

## 検証エラー形式の統一

デフォルトの `zValidator` は検証失敗時に Zod の生オブジェクトをステータス `400` で返します。ライブラリの内部構造をそのまま外へ出すとクライアントが扱いにくいため、第3引数のフックを使ってエラー形式を整えます。

```ts:src/lib/validator.ts
import type { Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { ZodType } from 'zod';

type Target = 'json' | 'query' | 'param' | 'form' | 'header' | 'cookie';

export const validate = <T extends ZodType>(target: Target, schema: T) => {
  return zValidator(target, schema, (result, c: Context) => {
    if (!result.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request',
            details: result.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        },
        422,
      );
    }
  });
};
```

小さなラッパー `validate()` を作っておくと、全ルートで検証失敗時のステータスコード（`422`）とレスポンス構造が自動的にそろいます。

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request",
    "details": [
      {
        "path": "title",
        "message": "Title is required"
      }
    ]
  }
}
```

## Standard Schema

Zod 以外にも Valibot や ArkType など複数のスキーマライブラリがあり、これらが共通仕様として実装しているのが **Standard Schema** です。Hono 周辺でも、Zod / Valibot / ArkType を同じ書き方で切り替えられる Middleware の `@hono/standard-validator`（`sValidator`）と、追加の Validator パッケージなしで Standard Schema を直接渡せる v5 の実験的機能 `defineHandler()`（`hono/handler`、第10章で紹介）が Standard Schema に対応しています。

本書の本編では OpenAPI 生成や Hono RPC との実績が豊富な Zod と `@hono/zod-validator` を一貫して使います。

次章ではバリデーションエラーだけでなく「404 Not Found」「認証エラー」「予期しない例外」までをひとつの仕組みにまとめる一貫した API エラー設計を整えます。
