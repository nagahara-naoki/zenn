---
title: "入力バリデーションとZod設計"
---

TypeScript でどれだけ厳密な型を書いても、HTTP リクエストとして外部から届く JSON やクエリ文字列は実行時にどんな形にもなり得ます。Hono v5 で `c.req.json()` の戻り値が `unknown` になったのも「外部入力は実行時に検証してから使う」という原則を型レベルで支えるためです。

ここでは TypeScript の型と実行時検証の境界、Hono 標準の `validator()` の仕組み、Zod と `@hono/zod-validator` による実践的なスキーマ設計、統一エラーラッパー、そして Standard Schema との関係を詳しく学びます。

## TypeScriptが保証する範囲と型アサーションの危険性

TypeScript の型チェックはコンパイル時に消えるため、実行時の JSON 構造までは守ってくれません。

```ts
// NG: as で型を決め打ちすると、実行時に title が欠落しても素通りする
app.post('/bad', async (c) => {
  const body = (await c.req.json()) as { title: string };
  return c.json({ upper: body.title.toUpperCase() }); // title が undefined なら実行時クラッシュ
});
```

外部入力に対して必要なのは、単なる真偽チェック（Validate）ではなく、余分なフィールドの除去や前後空白の `trim`・型変換まで含めて安全な値へ整える **Parse（パース）** です。

## Hono標準のvalidator()の仕組み

Hono 本体に同梱されている `hono/validator` は、バリデーション処理を Middleware としてルートへ差し込むための低レベル API です。

```ts
import { validator } from 'hono/validator';

app.post(
  '/memos',
  validator('json', (value, c) => {
    const title = typeof value?.title === 'string' ? value.title.trim() : '';
    if (!title) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'title は必須です' } }, 400);
    }
    return { title };
  }),
  (c) => {
    const { title } = c.req.valid('json'); // { title: string } と推論される
    return c.json({ title }, 201);
  },
);
```

`validator(target, fn)` が返したオブジェクトは、後続の Handler から **`c.req.valid(target)`** で型安全に取り出せます。ただ実務の複雑な入力を手書きの `typeof` 判定で書き続けるのは保守コストが高いため、通常はこの仕組みの上に載る **`@hono/zod-validator`** を使います。

## @hono/zod-validatorの導入と全ターゲット

Zod と Hono 向けミドルウェアをインストールします。

```bash
pnpm add zod @hono/zod-validator
```

`zValidator(target, schema)` をルートへ挟むと、入力の検証・変換・型推論が一度に完結します。

```mermaid
flowchart LR
  Req["HTTP Request<br/>unknown な入力"] --> V["zValidator(target, schema)"]
  V -- "検証 NG" --> E["400 VALIDATION_ERROR<br/>統一エラー形式"]
  V -- "検証 OK (Parse済み)" --> H["Handler<br/>c.req.valid(target) で型確定"]
```

`zValidator` の第1引数（ターゲット）には次の6種類を指定できます。

| ターゲット | 検証対象 | `c.req.valid(...)` で得られるもの |
|---|---|---|
| `'json'` | JSON リクエストボディ | パース・検証済みのオブジェクト |
| `'query'` | URL のクエリ文字列 | 文字列（または `z.coerce` 等で変換後）のオブジェクト |
| `'param'` | パスパラメータ（`:id` 等） | 形式検証済みのパラメータ |
| `'header'` | リクエストヘッダー | 検証済みヘッダー（**キーは小文字** で定義する） |
| `'cookie'` | リクエスト Cookie | 検証済み Cookie 値 |
| `'form'` | `application/x-www-form-urlencoded` / `multipart/form-data` | フォーム値・`File` オブジェクト |

複数のターゲットを1つのルートへ並べて検証することもできます。

```ts
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

const paramSchema = z.object({ id: z.string().uuid() });
const bodySchema = z.object({ title: z.string().trim().min(1).max(100) });

const app = new Hono();

app.patch(
  '/memos/:id',
  zValidator('param', paramSchema),
  zValidator('json', bodySchema),
  (c) => {
    const { id } = c.req.valid('param');
    const { title } = c.req.valid('json');
    return c.json({ id, title });
  },
);
```

なお `'json'` ターゲットを使う場合、クライアントは `Content-Type: application/json` を付けて送信する必要があります。また `'header'` ターゲットのキーはすべて小文字（例：`x-api-key`）でスキーマを定義してください。

## 統一エラー形式を返す共通ラッパー（validate）

`zValidator` をそのまま使うと、検証失敗時に Zod の内部エラーオブジェクトがそのまま返ります。本書ではすべての失敗レスポンスを `{ error: { code, message, details? } }` に統一するため、第3引数フックを共通ヘルパー `validate()` に閉じ込めます。

```ts
// src/validate.ts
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
            details: result.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        },
        400,
      );
    }
  });
```

このラッパーを1つ作っておけば、以降は `validate('json', schema)` と書くだけで、すべてのエンドポイントが同じ 400 JSON 構造とフィールド単位の `details` を返すようになります。

## Zodスキーマの実践パターンと落とし穴

実務の API で頻出する Zod の書き方と、特にハマりやすい落とし穴を押さえておきます。

### スキーマの再利用・更新用スキーマ・z.infer

作成用スキーマを基準にして、更新用（`PATCH`）は `.partial()` で全フィールド任意にしつつ「1項目以上必須」を `.refine()` で縛ると定義の重複を防げます。TypeScript の型も `z.infer<typeof schema>` から導出します。

```ts
const createMemoSchema = z.object({
  title: z.string().trim().min(1, 'タイトルは必須です').max(100),
  note: z.string().max(1000).nullable().optional(),
  pinned: z.boolean().default(false),
});

const updateMemoSchema = createMemoSchema
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: '更新する項目を1つ以上指定してください',
  });

type CreateMemoInput = z.infer<typeof createMemoSchema>;
type UpdateMemoInput = z.infer<typeof updateMemoSchema>;
```

### optional() と nullable() の違い

JSON API では「キーを省略できる（`undefined`）」と「明示的に `null` を送って値を消す（`null`）」は別の意味を持ちます。

- `.optional()`：キーの省略を許可する（`PATCH` で変更しない項目に使う）。
- `.nullable()`：`null` 値を許可する（説明文や期限を「未設定へクリアする」操作に使う）。

### クエリ文字列のz.coerceと真偽値の罠

URL のクエリパラメータは常に文字列で届きます。数値（`page` や `limit`）には `z.coerce.number()` を使うと数値変換と範囲チェックを同時に行えます。

```ts
// NG: z.coerce.boolean() は空でない文字列をすべて true にするため ?pinned=false も true になる
const badQuery = z.object({ pinned: z.coerce.boolean() });

// OK: 文字列を明示的に検査してから boolean へ変換する
const listQuerySchema = z.object({
  q: z.string().trim().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  pinned: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
```

## Standard SchemaとHono v5の広がり

現在では Zod だけでなく Valibot や ArkType といった TypeScript バリデーションライブラリが共通仕様 **Standard Schema** に準拠しています。Hono でも `@hono/standard-validator`（`sValidator`）を使えば同じ書き方で任意の Standard Schema ライブラリを選べます。

さらに Hono v5 で実験的に追加された `hono/handler` の `defineHandler()` は Standard Schema を直接受け取れる設計になっており、追加アダプターなしでリクエストとレスポンスの両方を検証できます（第10章で詳しく扱います）。

次章ではバリデーション以外のあらゆる失敗（404・権限エラー・業務エラー・予期しない 500 障害）を漏れなく安全にさばく **エラーハンドリング設計** を学びます。
