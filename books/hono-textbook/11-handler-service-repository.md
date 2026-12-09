---
title: "Handler・Service・Repositoryの責務分離"
---

ルートをファイル分割しても、Handler の中に SQL クエリ・重複チェック・所有者検証・外部 API 呼び出しをそのまま詰め込んでしまうと、コードはすぐに見通しが悪くなります。データベースを変えたいだけなのに HTTP 層を丸ごと触る羽目になり、業務ルール1つをテストするためだけに DB 起動が必要になってしまいます。

ここでは **Handler・Service・Repository** の3層に責務を分け、どの層が何を知ってよくて何を知ってはいけないのか、依存注入（DI）とテストの組み方、そして「あえて分割しすぎない判断基準」までを整理します。

## 3層の責務と一方向の依存

各層の仕事を1つずつに絞り、依存の矢印を常に Handler → Service → Repository Interface の一方向に揃えます。

```mermaid
flowchart LR
  H["Handler 層<br/>HTTP の入出力変換のみ"] --> S["Service 層<br/>業務ルール・認可・AppError"]
  S --> I["Repository Interface<br/>保存・取得の契約だけ定義"]
  M["InMemoryRepo (Fake)<br/>高速な単体テスト用"] -. 実装 .-> I
  D["D1Repo (第12章)<br/>Cloudflare D1 本番用"] -. 実装 .-> I
```

| 層 | 担当すること | 知ってはいけないこと |
|---|---|---|
| Handler | `c.req.valid()` 読み取り、Service 呼び出し、`c.json()` 返却 | SQL 構文、テーブル名、複雑な業務条件分岐 |
| Service | 業務ルール（重複禁止・上限・状態遷移）、所有者認可、`AppError` 送出 | Hono の `Context`、HTTP ステータス以外の HTTP 詳細、D1 固有 API |
| Repository | 永続化ストレージ（D1 やメモリ）との読み書き、DB 行 ↔ Domain 型変換 | HTTP リクエスト、認証トークン、業務ルール判断 |

## Handlerが肥大化するアンチパターン（悪い例 vs 良い例）

```ts
// NG: Handler に SQL・重複判定・整形が混在し、DB なしでは重複ルールすらテストできない
app.post('/memos', validate('json', createSchema), async (c) => {
  const { title } = c.req.valid('json');
  const existing = await c.env.DB.prepare('SELECT id FROM memos WHERE title = ?').bind(title).first();
  if (existing) {
    return c.json({ error: { code: 'DUPLICATE_TITLE', message: '重複しています' } }, 409);
  }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO memos (id, title) VALUES (?, ?)').bind(id, title).run();
  return c.json({ id, title }, 201);
});
```

これを3層へ分けると、Handler はわずか数行の「HTTP と Service の橋渡し」になります。

```ts
// OK: Handler は入力を取り出して Service を呼び、結果を JSON 化するだけ
export const createMemoRoutes = (getService: (c: Context) => MemoService) =>
  new Hono().post('/memos', validate('json', createSchema), async (c) => {
    const memo = await getService(c).createMemo(c.req.valid('json').title);
    return c.json(memo, 201);
  });
```

## Repository InterfaceとServiceの設計

まず保存の契約をインターフェースとして定義します。ここで返す型は DB の生カラム名（`created_at` のようなスネークケース）ではなく、アプリ内で扱いやすい Domain Model（`createdAt` のようなキャメルケース）に整えます。

```ts
// src/services/memo-service.ts
import { AppError } from '../lib/errors';

export type Memo = {
  id: string;
  title: string;
  createdAt: string;
};

export interface MemoRepository {
  findAll(): Promise<Memo[]>;
  findByTitle(title: string): Promise<Memo | null>;
  create(memo: Memo): Promise<Memo>;
}

export class MemoService {
  constructor(private readonly repo: MemoRepository) {}

  async listMemos(): Promise<Memo[]> {
    return this.repo.findAll();
  }

  async createMemo(title: string): Promise<Memo> {
    const duplicated = await this.repo.findByTitle(title);
    if (duplicated) {
      throw new AppError(409, 'DUPLICATE_TITLE', '同じタイトルのメモが既にあります');
    }
    const memo: Memo = {
      id: crypto.randomUUID(),
      title,
      createdAt: new Date().toISOString(),
    };
    return this.repo.create(memo);
  }
}
```

### ServiceへContext（c）を渡さない理由

初学者がやりがちな失敗が、`service.createMemo(c)` のように Hono の `Context` をそのまま Service へ渡してしまうことです。`Context` を渡した瞬間に Service は HTTP リクエスト構造へ強く結びつき、CLI バッチやキュー処理から再利用できなくなり、単体テストでも `Context` のモックが必要になります。

Service の引数には `title: string` や `userId: string` といった純粋なデータだけを渡し、戻り値も `Memo` のような素のオブジェクトを返します。業務上の異常は `AppError` を `throw` すれば、上位の `app.onError()` が自動で統一エラー JSON へ変換してくれます。

## 依存注入（DI）の2つのパターン

Hono では外部の DI コンテナライブラリを使わなくても、次の2つのシンプルな方法で Service / Repository を差し替えられます。

1. ファクトリー関数で注入する（`createApp(getRepo)`）：テストではインメモリ Repository を返し、本番では `c.env.DB` から `D1MemoRepository` を生成して返す関数を渡す。型が明快で最も扱いやすい。
2. Middleware で `c.set('memoService', ...)` する：ルート数が多いアプリで、リクエストごとに Middleware が `new MemoService(new D1MemoRepository(c.env.DB))` を生成して `c.var.memoService` へ詰める。

Cloudflare Workers では `c.env.DB` がリクエストごとに渡されるため、どちらの方式でも「リクエスト実行時に `c.env` から Repository を組み立てる」点が共通の約束事です。

## トランザクション境界の考え方

複数のテーブルを同時に更新する処理（たとえば注文作成と在庫減算など）では、途中で失敗したときに中途半端な状態を残さないトランザクション管理が必要です。

Repository の細切れメソッドを Handler から個別に呼ぶとトランザクションの境界が崩れます。複数書き込みをまとめる必要がある場合は、Service 層の1メソッドを業務上の処理単位とし、Repository 側にまとまった操作（D1 なら第12章の `db.batch([...])`）を提供する設計にします。

## Fake RepositoryによるService単体テスト

テストダブルには振る舞いを簡易実装する Fake（インメモリ実装）と、呼び出し回数などを検証する Mock（`vi.fn()`）があります。Repository のテストには、実際の保存・検索の動きを再現できる Fake が最も壊れにくく効果的です。

```ts
// src/services/memo-service.test.ts
import { describe, expect, it } from 'vitest';
import { MemoService, type Memo, type MemoRepository } from './memo-service';

const createFakeMemoRepo = (): MemoRepository => {
  const rows: Memo[] = [];
  return {
    findAll: async () => [...rows],
    findByTitle: async (title) => rows.find((m) => m.title === title) ?? null,
    create: async (memo) => {
      rows.push(memo);
      return memo;
    },
  };
};

describe('MemoService', () => {
  it('新しいメモを作成し一覧で取得できる', async () => {
    const service = new MemoService(createFakeMemoRepo());
    const created = await service.createMemo('設計メモ');
    const all = await service.listMemos();

    expect(all).toEqual([created]);
  });

  it('同じタイトルの二重登録は 409 DUPLICATE_TITLE で拒否する', async () => {
    const service = new MemoService(createFakeMemoRepo());
    await service.createMemo('買い物');

    await expect(service.createMemo('買い物')).rejects.toMatchObject({
      status: 409,
      code: 'DUPLICATE_TITLE',
    });
  });
});
```

HTTP も DB も一切使わないため、テストは数ミリ秒で完了し、業務ルールの変更に強いテストスイートになります。

## 分割しすぎない判断基準

3層分離は常に必須ではありません。たとえばヘルスチェック（`GET /health`）や、単なる外部 API のプロキシ、あるいは単純な1テーブル参照だけの小さなツールにまで機械的に Service と Repository を作ると、ただの「横流しファイル」が増えるだけになります。

- 業務ルール・認可判定・複数操作の調整がある → Service を作る
- DB の差し替えや SQL の隔離・単体テストの高速化が必要 → Repository を作る
- 単純な疎通確認や固定 JSON 返却 → Handler に直接書く

「責務が増えたときに切り出す」柔軟さを持つことで、Hono らしい軽快さを保てます。次章ではこの `MemoRepository` の本番実装として Cloudflare D1 を接続し、`@cloudflare/vitest-pool-workers` で実際の SQLite に対する結合テストを書きます。
