---
title: "Cloudflare D1と実践テスト"
---

前章で作った `MemoRepository` の実装をメモリから Cloudflare D1（SQLite ベースのサーバーレス DB）へ差し替えます。Workers のバインディング設定、プリペアドステートメントによる安全な SQL 実行、そして Workers ランタイム上でのテスト方法を確認します。

## wrangler.jsoncと型生成（cf-typegen）

D1 データベースを作成し、`wrangler.jsonc` の `d1_databases` にバインディング名 `DB` を登録します。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "memo-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "memo-db",
      "database_id": "<作成したUUID>"
    }
  ]
}
```

設定を書いたら型定義ファイルを生成します。これで `c.env.DB` が `D1Database` 型として補完されます。

```bash
pnpm exec wrangler d1 create memo-db
pnpm exec wrangler types --env-interface CloudflareBindings
```

テーブル定義は `migrations/0001_create_memos.sql` のようなマイグレーションファイルに置き、`wrangler d1 migrations apply memo-db --local` でローカル環境へ適用します。

```sql
CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

## D1MemoRepositoryの実装

第11章の `MemoRepository` を D1 で実装します。SQL へ値を埋め込むときは **必ず `?` プレースホルダと `.bind()` を使う** ことで SQL インジェクションを防ぎます。

```ts
import type { Memo, MemoRepository } from './memo-service';

export class D1MemoRepository implements MemoRepository {
  constructor(private readonly db: D1Database) {}

  async findAll(): Promise<Memo[]> {
    const { results } = await this.db
      .prepare('SELECT id, title FROM memos ORDER BY created_at DESC')
      .all<Memo>();
    return results;
  }

  async create(title: string): Promise<Memo> {
    const id = crypto.randomUUID();
    await this.db
      .prepare('INSERT INTO memos (id, title) VALUES (?, ?)')
      .bind(id, title)
      .run();
    return { id, title };
  }
}
```

Hono 側では `new Hono<{ Bindings: CloudflareBindings }>()` を使い、リクエストごとに `c.env.DB` を渡して Repository と Service を組み立てます。

```mermaid
flowchart LR
  Req["Request"] --> H["Hono Handler<br/>c.env.DB を取得"]
  H --> R["new D1MemoRepository(c.env.DB)"]
  R --> D1["Cloudflare D1<br/>SQLite"]
```

:::message
Cloudflare Workers では `c.env.DB` はリクエスト実行時のバインディングとして渡されるため、モジュールトップレベルで `D1MemoRepository` を固定生成せず、リクエスト内で（または軽量な Middleware で）生成して `c.set()` します。
:::

## @cloudflare/vitest-pool-workersによるD1結合テスト

インメモリの単体テストに加えて、実際の SQL 構文や制約が D1 上で正しく動くかも自動テストで検証できます。`@cloudflare/vitest-pool-workers` を使うと、Vitest がローカルの Workers ランタイム（Miniflare）内で走り、`cloudflare:test` から本物と同じ API の `env.DB` を利用できます。

```ts
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { D1MemoRepository } from './d1-memo-repository';

describe('D1MemoRepository', () => {
  beforeEach(async () => {
    await env.DB.exec(
      'CREATE TABLE IF NOT EXISTS memos (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))',
    );
    await env.DB.exec('DELETE FROM memos');
  });

  it('D1 へ保存したメモを取得できる', async () => {
    const repo = new D1MemoRepository(env.DB);
    const created = await repo.create('D1 の動作確認');
    const all = await repo.findAll();

    expect(all).toEqual([{ id: created.id, title: 'D1 の動作確認' }]);
  });
});
```

単体テストはメモリ実装で高速に回し、SQL やマイグレーションの検証だけを D1 結合テストへ任せる二段構えにすると、開発速度と信頼性のバランスが取れます。

これで第3部の設計と永続化が揃いました。次章から第4部に入り、実務の API に欠かせない検索・ソート・ページネーションを学びます。
