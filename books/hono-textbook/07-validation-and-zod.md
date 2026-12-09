---
title: "入力バリデーションとZod設計"
---

Hono v5 では `c.req.json()` が `unknown` を返すようになりました。外部から届く JSON やクエリは型どおりとは限らないため、Handler の手前で検証して型を確定させる層が必要です。ここでは Zod と `@hono/zod-validator` を使った最小の検証パターンを学びます。

## バリデーションをMiddlewareに置く理由

リクエスト検証を各 Handler の先頭で `if` 文として書き始めると、ビジネスロジックと入力チェックが混ざり、エラー形式もバラバラになります。`@hono/zod-validator` を Middleware として挟めば、不正な入力を手前で止め、通過したデータだけを型付きで Handler へ渡せます。

```mermaid
flowchart LR
  Req["HTTP Request<br/>unknown な入力"] --> V["zValidator('json', schema)"]
  V -- "検証 NG" --> E["400 VALIDATION_ERROR<br/>統一エラー形式"]
  V -- "検証 OK" --> H["Handler<br/>c.req.valid('json') で型確定"]
```

## パッケージ導入と最小構成

まず `zod` と `@hono/zod-validator` を追加します。

```bash
pnpm add zod @hono/zod-validator
```

スキーマを定義し、`zValidator('json', schema)` をルートの途中に差し込みます。検証に成功した値には `c.req.valid('json')` でアクセスでき、TypeScript の型が自動で推論されます。

```ts
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

const createMemoSchema = z.object({
  title: z.string().trim().min(1, 'タイトルは必須です').max(100),
  pinned: z.boolean().default(false),
});

const app = new Hono();

app.post('/memos', zValidator('json', createMemoSchema), (c) => {
  const input = c.req.valid('json'); // { title: string; pinned: boolean }
  return c.json({ id: crypto.randomUUID(), ...input }, 201);
});
```

`zValidator` の第1引数（ターゲット）を切り替えるだけで、リクエストの各部位を同じ要領で検証できます。

| ターゲット | 対象データ | よくある用途 |
|---|---|---|
| `'json'` | JSON ボディ | `POST` / `PATCH` の入力ペイロード |
| `'query'` | クエリ文字列 | 検索語・並び替え・ページ番号 |
| `'param'` | パスパラメータ | UUID や数値 ID の形式チェック |
| `'header'` / `'cookie'` / `'form'` | ヘッダー・Cookie・フォーム | カスタムヘッダーやフォーム送信の検証 |

## エラーレスポンスを統一する共通ラッパー

`zValidator` のデフォルトのエラー応答は Zod の内部構造をそのまま返します。本書ではすべてのエラーを `{ error: { code, message, details? } }` に統一したいので、第3引数フックを1か所のヘルパー関数に閉じ込めます。

```ts
import { zValidator } from '@hono/zod-validator';
import type { ValidationTargets } from 'hono';
import type { ZodType } from 'zod';

export const validate = <
  T extends keyof ValidationTargets,
  S extends ZodType,
>(
  target: T,
  schema: S,
) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: '入力内容に誤りがあります',
            details: result.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
        },
        400,
      );
    }
  });
```

この `validate('json', schema)` を使えば、どのエンドポイントでも同じエラー JSON が返り、クライアント側のエラー処理が単純になります。

## クエリ文字列とz.coerce

URL のクエリパラメータはすべて文字列として届くため、数値や真偽値をそのまま `z.number()` で検証すると失敗します。件数やページ番号には `z.coerce.number()` を使って数値へ変換しながら範囲チェックします。

```ts
const listQuerySchema = z.object({
  q: z.string().trim().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

app.get('/memos', validate('query', listQuerySchema), (c) => {
  const { q, limit } = c.req.valid('query'); // limit は number
  return c.json({ q: q ?? null, limit });
});
```

:::message
`z.coerce.boolean()` は空でない文字列をすべて `true` に変換するため、`'false'` も `true` になります。クエリの真偽値は `z.enum(['true', 'false']).transform((v) => v === 'true')` のように明示的に変換してください。
:::

## Standard SchemaとHono v5の広がり

Zod 以外のバリデータ（Valibot や ArkType など）も共通仕様「Standard Schema」に対応しています。Hono v5 で実験的に追加された `hono/handler` の `defineHandler()` は Standard Schema を直接受け取れるため、アダプターなしで Zod スキーマを渡せるようになりました（詳しくは第10章で扱います）。

次章ではバリデーション以外の例外（404・権限エラー・予期しない 500）を一元管理するエラー設計を学びます。
