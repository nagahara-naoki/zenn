---
title: "検索・ソート・ページネーションの設計"
---

開発初期に10件しかなかったデータも、運用が続くと数千件、数万件へと膨らみます。その状態で `SELECT * FROM memos` のように全件を返し続けると、レスポンスの転送量・JSON シリアライズ時間・Workers のメモリ消費が一気に限界へ達します。

ここではクエリパラメータの安全な検証、Offset 方式と Cursor 方式の選び分け、SQL インジェクションを防ぐ動的 `ORDER BY` と `WHERE` 句の組み立て、`COUNT(*)` とメタデータ設計、さらにインデックスの基本までを詳しく整理します。

## クエリパラメータのZod設計

一覧 API のクエリパラメータでは **デフォルト値** と上限値を必ず定義します。特に `limit` の上限（例：`max(100)`）を忘れると、悪意あるリクエスト `?limit=1000000` だけでサービスを圧迫できてしまいます。

```ts
import { z } from 'zod';

export const listMemosQuerySchema = z.object({
  q: z.string().trim().min(1).max(50).optional(),
  pinned: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  sort: z.enum(['createdAt', 'title']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListMemosQuery = z.infer<typeof listMemosQuerySchema>;
```

`q` に `.trim().min(1)` を付けておくと、`?q=   ` のような空白だけの検索語を弾いたり（あるいは `.transform((v) => v || undefined)` で検索条件なし扱いにしたり）できます。

## 安全な動的ORDER BYの組み立て（ホワイトリスト方式）

SQL のプリペアドステートメント（`?`）でバインドできるのは値だけです。カラム名や `ASC` / `DESC` のキーワードはバインドできないため、文字列として SQL へ組み込む必要があります。ここでクライアントからの入力をそのまま埋め込むと、SQL インジェクションの典型的な抜け道になります。

```ts
// NG: クエリ文字列を直接 SQL に結合している（SQL インジェクションの危険）
const badSql = `SELECT id, title FROM memos ORDER BY ${sort} ${order}`;

// OK: 許可された識別子だけを固定マップ（ホワイトリスト）から引く
const SORT_COLUMNS = {
  createdAt: 'created_at',
  title: 'title',
} as const;

export const buildOrderBy = (
  sort: keyof typeof SORT_COLUMNS,
  order: 'asc' | 'desc',
): string => {
  const column = SORT_COLUMNS[sort];
  const direction = order === 'asc' ? 'ASC' : 'DESC';
  return `${column} ${direction}, id DESC`;
};
```

末尾にタイブレーカーとして `, id DESC` を足しておくと、`created_at` が同じ時刻のレコード同士でもページ間で順番が入れ替わる現象を防げます。

## 複数条件のWHERE句とLIKEエスケープ

絞り込み（`pinned`）とキーワード検索（`q`）のように複数の任意条件を組み合わせるときは、条件配列 `conditions` とバインド配列 `params` を並行して積み上げます。

```ts
const escapeLike = (keyword: string): string =>
  keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export const buildWhereClause = (filter: { q?: string; pinned?: boolean }) => {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.q) {
    conditions.push("title LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(filter.q)}%`);
  }
  if (filter.pinned !== undefined) {
    conditions.push('pinned = ?');
    params.push(filter.pinned ? 1 : 0);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { whereSql, params };
};
```

`LIKE` 検索で `%` や `_` をそのまま渡すとワイルドカードとして解釈されてしまうため、`escapeLike()` と `ESCAPE '\'` で通常の文字として扱うのが丁寧な実装です。

## Offset方式とCursor方式の仕組みと使い分け

ページネーションには大きく2つの方式があり、UI とデータ規模によって選び分けます。

| 方式 | パラメータ例 | メリット | デメリット | 向く画面 |
|---|---|---|---|---|
| Offset 方式 | `?page=3&limit=20` | 実装が単純。「3ページ目へ直接移動」ができる | 深いページほど `OFFSET` スキャンが重い。新着挿入で行がズレる | 管理画面・検索結果・中規模データ |
| Cursor 方式 | `?cursor=2026-12-01T...&limit=20` | 大規模でも一定速度。新着が入っても重複・抜けが起きにくい | 任意のページ番号へ直接ジャンプできない | タイムライン・チャット・無限スクロール |

Cursor 方式では「前のページの末尾レコードの基準値（日時や ID）」を `cursor` として受け取り、`WHERE created_at < ? ORDER BY created_at DESC LIMIT ?` で次ページを引きます。さらに `LIMIT (limit + 1)` で1件余分に取得し、`rows.length > limit` なら次ページあり（`hasNext = true`）と判定すると、重い `COUNT(*)` 自体を省略できます。

## itemsとmetaで統一したレスポンスとCOUNT(*)の注意点

一覧 API のレスポンスは配列 `[...]` を直接返さず、`{ items, meta }` で包みます。トップレベルをオブジェクトにしておけば、後から `nextCursor` や集計情報を足しても破壊的変更になりません。

```mermaid
flowchart LR
  Req["GET /memos?q=hono&sort=title&page=2&limit=10"] --> V["validate('query', listMemosQuerySchema)"]
  V --> W["buildWhereClause() で<br/>WHERE 句と params を1回だけ生成"]
  W --> Q1["SELECT ... WHERE ... ORDER BY ... LIMIT ? OFFSET ?"]
  W --> Q2["SELECT COUNT(*) AS total ... 同じ WHERE を適用"]
  Q1 & Q2 --> Res["{ items, meta: { page, limit, total, hasNext } }"]
```

`COUNT(*)` を実行するときに陥りやすいバグが、「一覧取得の `SELECT` には `WHERE` を付けたのに、`COUNT(*)` には `WHERE` を付け忘れる」ミスです。`buildWhereClause()` の戻り値を2つのクエリで共用すれば、この食い違いを構造的に防げます。

```ts
async search(query: ListMemosQuery) {
  const { whereSql, params } = buildWhereClause({ q: query.q, pinned: query.pinned });
  const orderBy = buildOrderBy(query.sort, query.order);
  const offset = (query.page - 1) * query.limit;

  const listStmt = this.db
    .prepare(`SELECT id, title, created_at FROM memos ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
    .bind(...params, query.limit, offset);

  const countStmt = this.db
    .prepare(`SELECT COUNT(*) AS total FROM memos ${whereSql}`)
    .bind(...params);

  const [listRes, countRes] = await this.db.batch([listStmt, countStmt]);
  const items = (listRes.results as MemoRow[]).map(toMemo);
  const total = Number((countRes.results[0] as { total: number })?.total ?? 0);

  return {
    items,
    meta: { page: query.page, limit: query.limit, total, hasNext: offset + items.length < total },
  };
}
```

D1 の `db.batch()` を使って一覧取得と件数取得を1回のネットワーク往復にまとめている点も実務で効く工夫です。

## インデックスを意識した設計

検索条件（`WHERE`）や並び替え（`ORDER BY`）に頻繁に使うカラムには、マイグレーションでインデックスを張ります。

```sql
CREATE INDEX IF NOT EXISTS idx_memos_pinned_created ON memos (pinned, created_at DESC);
```

なお前方一致でない部分一致検索（`LIKE '%keyword%'`）は通常の B-Tree インデックスが効きにくいため、データ規模が大きくなった場合は SQLite の全文検索（FTS5）や検索専用サービスの導入を検討します。

次章では「誰からのリクエストか」を安全に識別する認証と JWT（`hono/jwt`）を、基礎概念から API の詳細・運用上の注意点まで学びます。
