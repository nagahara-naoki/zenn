---
title: "Cloudflare D1と実践テスト"
---

前章で作った `MemoRepository` のインターフェースに、いよいよ本番向けの永続化実装として **Cloudflare D1** を接続します。D1 は Cloudflare Workers から直接バインディング経由で呼び出せる SQLite ベースのサーバーレスリレーショナルデータベースです。接続プールやパスワード管理が不要で、ローカル開発でも Wrangler が同等の SQLite を自動再現してくれます。

ここでは `wrangler.jsonc` のバインディング設定と型生成、テーブル設計とマイグレーション、D1 の主要 API（`prepare`・`bind`・`all`・`first`・`run`・`batch`・`exec`）、SQL インジェクション対策、そして `@cloudflare/vitest-pool-workers` による結合テストまでを体系的に学びます。

## D1バインディング設定と型生成（wrangler types）

まず Wrangler CLI で D1 データベースを作成します。

```bash
pnpm exec wrangler d1 create memo-db
```

出力された `database_id` を `wrangler.jsonc` の `d1_databases` 配列へ追加します。`binding: "DB"` がコード内の `c.env.DB` に対応します。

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

設定を保存したら、`wrangler types` で `worker-configuration.d.ts` を自動生成します。

```bash
pnpm exec wrangler types --env-interface CloudflareBindings
```

これで `new Hono<{ Bindings: CloudflareBindings }>()` と書くだけで `c.env.DB` が `D1Database` 型として認識されます。手書きで `DB: D1Database` を書き直す必要がなく、`wrangler.jsonc` と TypeScript の型が常に一致します。

## テーブル設計とマイグレーション

テーブル変更は SQL を手打ちするのではなく、履歴が残るマイグレーションファイルで管理します。

```bash
pnpm exec wrangler d1 migrations create memo-db create_memos
```

生成された `migrations/0001_create_memos.sql` へ、制約とインデックスを含めたテーブル定義を書きます。

```sql
CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_memos_created_at ON memos (created_at DESC);
```

SQLite / D1 のテーブル設計では、`PRIMARY KEY`・`NOT NULL`・`UNIQUE`・`FOREIGN KEY` といった制約をデータベース側にも必ず入れておきます。アプリ側の検証に加えて DB 制約を張ることで、並行リクエスト時の重複登録やデータ不整合を最後の砦で防げます。

ローカルと本番への適用コマンドは次のとおりです。

```bash
# ローカル開発用 SQLite へ適用
pnpm exec wrangler d1 migrations apply memo-db --local

# 本番 D1 へ適用（本番デプロイ前に実行）
pnpm exec wrangler d1 migrations apply memo-db --remote
```

## D1の主要API詳解

`c.env.DB`（`D1Database`）が提供するメソッドのうち、日常で使うのは次の7つです。

| API | 戻り値・役割 | 主な使いどころ |
|---|---|---|
| `db.prepare(sql)` | `D1PreparedStatement` を生成 | すべてのパラメータ付き SQL の出発点 |
| `.bind(...values)` | `?` プレースホルダへ値を安全にバインド | 外部入力を含むクエリ（必須） |
| `.all<T>()` | `{ results: T[], success, meta }` | 複数行を取得する `SELECT` |
| `.first<T>()` | `T \| null` | 1行だけ取得する `SELECT`（`WHERE id = ?` 等） |
| `.run()` | `{ success, meta }`（`meta.changes` で更新件数確認） | `INSERT`・`UPDATE`・`DELETE` |
| `db.batch([...stmts])` | 複数ステートメントをアトミックに一括実行 | トランザクションが必要な複数書き込み |
| `db.exec(sql)` | 生 SQL を直接実行（バインド不可） | テスト初期化など固定 DDL のみ（外部入力には使わない） |

### SQLインジェクションを防ぐPrepared Statement

SQL 文字列へテンプレートリテラルで変数を直接埋め込むのは絶対に避け、必ず `?` プレースホルダと `.bind()` を使います。

```ts
// NG: 文字列結合すると SQL インジェクションが成立する
await db.prepare(`SELECT * FROM memos WHERE title = '${title}'`).first();

// OK: プレースホルダと bind() を使えば値が SQL 構文として解釈されない
await db.prepare('SELECT id, title, created_at FROM memos WHERE title = ?').bind(title).first();
```

## D1MemoRepositoryの実装とDB行の変換

前章の `MemoRepository` を D1 で実装します。DB 内のスネークケース（`created_at`）を Domain Model（`createdAt`）へ変換する責務も Repository 内に閉じ込める設計です。また `UNIQUE` 制約違反など DB 固有のエラーを捕捉して `AppError(409, ...)` へ変換しておくと、同時リクエスト時の競合も安全に処理できます。

```ts
// src/repositories/d1-memo-repository.ts
import { AppError } from '../lib/errors';
import type { Memo, MemoRepository } from '../services/memo-service';

type MemoRow = { id: string; title: string; created_at: string };

const toMemo = (row: MemoRow): Memo => ({
  id: row.id,
  title: row.title,
  createdAt: row.created_at,
});

export class D1MemoRepository implements MemoRepository {
  constructor(private readonly db: D1Database) {}

  async findAll(): Promise<Memo[]> {
    const { results } = await this.db
      .prepare('SELECT id, title, created_at FROM memos ORDER BY created_at DESC')
      .all<MemoRow>();
    return results.map(toMemo);
  }

  async findByTitle(title: string): Promise<Memo | null> {
    const row = await this.db
      .prepare('SELECT id, title, created_at FROM memos WHERE title = ?')
      .bind(title)
      .first<MemoRow>();
    return row ? toMemo(row) : null;
  }

  async create(memo: Memo): Promise<Memo> {
    try {
      await this.db
        .prepare('INSERT INTO memos (id, title, created_at) VALUES (?, ?, ?)')
        .bind(memo.id, memo.title, memo.createdAt)
        .run();
      return memo;
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE')) {
        throw new AppError(409, 'DUPLICATE_TITLE', '同じタイトルのメモが既にあります');
      }
      throw err;
    }
  }
}
```

リクエストから D1 までの流れは次のようになります。

```mermaid
flowchart LR
  Req["HTTP Request"] --> H["Hono Handler<br/>c.env.DB を取得"]
  H --> S["MemoService<br/>業務ルールを実行"]
  S --> R["D1MemoRepository<br/>prepare().bind() + 型変換"]
  R --> D1["Cloudflare D1<br/>SQLite"]
```

## @cloudflare/vitest-pool-workersによるD1結合テスト

インメモリ Fake での単体テストだけでは、「SQL のカラム名を打ち間違えた」「`UNIQUE` 制約が効いていなかった」といった DB 層のバグを見逃します。そこで `@cloudflare/vitest-pool-workers` を使い、ローカルの Workers ランタイム（Miniflare）と本物と同じ API の D1 上で Repository の結合テストを動かします。

```bash
pnpm add -D @cloudflare/vitest-pool-workers
```

Workers テスト用の設定ファイル `vitest.workers.config.ts` を用意します。

```ts
import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: './wrangler.jsonc' },
      },
    },
  },
});
```

テストコードからは `cloudflare:test` モジュールの `env.DB` をそのまま使って検証できます。

```ts
// src/repositories/d1-memo-repository.workers.test.ts
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { D1MemoRepository } from './d1-memo-repository';

const CREATE_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS memos (id TEXT PRIMARY KEY, title TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')))";

describe('D1MemoRepository', () => {
  beforeEach(async () => {
    await env.DB.exec(CREATE_TABLE_SQL);
    await env.DB.exec('DELETE FROM memos');
  });

  it('作成したメモを保存し findAll / findByTitle で取得できる', async () => {
    const repo = new D1MemoRepository(env.DB);
    const created = await repo.create({
      id: 'memo-1',
      title: 'D1 の確認',
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    expect(await repo.findAll()).toEqual([created]);
    expect(await repo.findByTitle('D1 の確認')).toEqual(created);
  });

  it('UNIQUE 制約違反を 409 DUPLICATE_TITLE に変換する', async () => {
    const repo = new D1MemoRepository(env.DB);
    const memo = { id: '1', title: '重複テスト', createdAt: '2026-12-01T00:00:00.000Z' };
    await repo.create(memo);

    await expect(repo.create({ ...memo, id: '2' })).rejects.toMatchObject({
      status: 409,
      code: 'DUPLICATE_TITLE',
    });
  });
});
```

### テストの役割分担（Unit と Integration）

- 単体テスト（通常の Vitest）：`MemoService` の業務ルールや `app.request()` の HTTP 入出力を Fake Repository で高速に検証する。
- 結合テスト（`vitest.workers.config.ts`）：`D1MemoRepository` の SQL 構文・制約・マイグレーションとの整合性を Workers ランタイム上で検証する。

この二段構えにしておくと、普段の開発中は数十ミリ秒の単体テストで素早く回し、CI やマージ前に D1 結合テストで SQL まで確実に保証できます。

### D1を使うときの実務上の注意点

- SQLite には独立した `BOOLEAN` 型がないため、`INTEGER`（`0` / `1`）で保存し、Repository の `toMemo()` 変換で TypeScript の `boolean` へ戻す。
- 複数テーブルの整合性が必要な処理は `db.batch([...])` で1回の往復にまとめ、レイテンシと途中失敗の両方を防ぐ。
- `SELECT *` は避け、必要なカラムを明示することで将来カラムが増えたときの転送量と型ズレを防ぐ。

これで第3部の設計・永続化・テストが完成しました。次章から第4部に入り、データ件数が増えても破綻しない検索・ソート・ページネーションの設計を学びます。
