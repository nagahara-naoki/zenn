---
title: "検索・ソート・ページネーションの設計"
---

データ件数が増えたとき、一覧 API が全件を返し続けるとレスポンスもメモリも膨らみます。クエリパラメータを Zod で安全に受け取り、ホワイトリストで並び順を制御して、メタ情報付きの統一形式で返す基本パターンを整理します。

## クエリパラメータの設計と検証

検索（`q`）、並び替え（`sort` / `order`）、ページ分割（`page` / `limit`）のすべてにデフォルト値と上限を設定します。

```ts
import { z } from 'zod';

export const listQuerySchema = z.object({
  q: z.string().trim().max(50).optional(),
  sort: z.enum(['createdAt', 'title']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
```

`limit` に上限（例：`max(100)`）を設けておくと、`?limit=999999` のような過剰リクエストで DB やメモリを圧迫される事故を防げます。

## SQLのORDER BYはホワイトリストで組み立てる

SQL のプリペアドステートメント（`?`）は **値** しかバインドできず、カラム名や `ASC` / `DESC` はバインドできません。入力文字列をそのまま SQL に結合すると SQL インジェクションの原因になるため、固定の対応表（ホワイトリスト）から安全に引きます。

```ts
const SORT_COLUMNS = {
  createdAt: 'created_at',
  title: 'title',
} as const;

export const buildOrderBy = (sort: keyof typeof SORT_COLUMNS, order: 'asc' | 'desc') => {
  const column = SORT_COLUMNS[sort];
  const direction = order === 'asc' ? 'ASC' : 'DESC';
  return `${column} ${direction}`;
};
```

検索条件の `LIKE` 句は `?` で値をバインドし、取得件数と開始位置は `LIMIT ? OFFSET ?`（`offset = (page - 1) * limit`）で渡します。

## itemsとmetaで一覧レスポンスを統一する

一覧 API は配列を直接返すのではなく、`items` と `meta` を包んだオブジェクトにしておくと、あとから件数や次ページの有無を追加しても破壊的変更になりません。

```mermaid
flowchart LR
  Q["GET /memos?q=hono&sort=title&page=2&limit=10"] --> V["Zod 検証<br/>デフォルト値と上限を適用"]
  V --> SQL["WHERE + 安全な ORDER BY<br/>LIMIT / OFFSET + COUNT(*)"]
  SQL --> Res["{ items: [...], meta: { page, limit, total, hasNext } }"]
```

```ts
app.get('/memos', validate('query', listQuerySchema), async (c) => {
  const { q, sort, order, page, limit } = c.req.valid('query');
  const offset = (page - 1) * limit;

  // Repository から該当ページと総件数を取得する想定
  const { items, total } = await repo.search({ q, orderBy: buildOrderBy(sort, order), limit, offset });

  return c.json({
    items,
    meta: { page, limit, total, hasNext: offset + items.length < total },
  });
});
```

## オフセット方式とカーソル方式の選び方

ページ番号で移動する管理画面や検索結果には実装が単純なオフセット方式（`page` / `limit`）が向いています。一方、タイムラインのように新着が頻繁に差し込まれる大規模データでは、`OFFSET` のズレや読み飛ばしを避けるカーソル方式（`cursor=<最後のIDまたは日時>&limit=20`）を選びます。

次章では API に「誰からのリクエストか」を識別する JWT 認証（`hono/jwt`）を組み込みます。
