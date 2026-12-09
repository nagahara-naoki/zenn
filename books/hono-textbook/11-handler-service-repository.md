---
title: "Handler・Service・Repositoryの責務分離"
---

Handler の中に SQL や業務ルールを直接書き始めると、データベースを変えるたびにルート全体へ手を入れる羽目になります。ここでは HTTP・業務ルール・データ保存を3つの層に分け、小さなコードでテストしやすい構造を作ります。

## 3層の役割と依存の向き

各層の責務を1つずつに絞り、依存を一方向（Handler → Service → Repository）に揃えます。

```mermaid
flowchart LR
  H["Handler<br/>HTTPの変換だけを担当"] --> S["Service<br/>業務ルールを担当"]
  S --> I["Repository Interface<br/>保存の抽象"]
  M["InMemoryRepo<br/>テスト用"] -. 実装 .-> I
  D["D1Repo<br/>本番用（第12章）"] -. 実装 .-> I
```

- Handler はリクエストを受け取って Service を呼び、戻り値を `c.json()` で返すだけに留めます。
- Service は「件数上限」や「タイトル重複の禁止」といった業務ルールを持ち、HTTP の `Context` に依存しません。
- Repository はデータの読み書きだけを抽象化し、保存先がメモリでも Cloudflare D1 でも同じインターフェースで差し替えられるようにします。

## RepositoryインターフェースとServiceの最小実装

まず保存の契約をインターフェースで定義し、その契約だけを見る `MemoService` を書きます。

```ts
import { AppError } from './errors';

export type Memo = { id: string; title: string };

export interface MemoRepository {
  findAll(): Promise<Memo[]>;
  create(title: string): Promise<Memo>;
}

export class MemoService {
  constructor(private readonly repo: MemoRepository) {}

  async createMemo(title: string): Promise<Memo> {
    const existing = await this.repo.findAll();
    if (existing.some((m) => m.title === title)) {
      throw new AppError(409, 'DUPLICATE_TITLE', '同じタイトルのメモが既にあります');
    }
    return this.repo.create(title);
  }
}
```

`MemoService` には `Hono` も `Context` も SQL も出てきません。そのため業務ルールの変更が HTTP や DB に波及しにくくなります。

## HandlerからServiceを呼び出す

Handler 側は引数で受け取った `service`（または `c.var` 経由で注入したインスタンス）を呼ぶだけです。

```ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './validate';
import type { MemoService } from './memo-service';

const createSchema = z.object({ title: z.string().trim().min(1).max(100) });

export const createMemoRoutes = (service: MemoService) =>
  new Hono()
    .post('/memos', validate('json', createSchema), async (c) => {
      const memo = await service.createMemo(c.req.valid('json').title);
      return c.json(memo, 201);
    });
```

Service が投げた `AppError(409, ...)` はそのまま第8章の `app.onError()` に届くため、Handler に `try / catch` を並べる必要もありません。

## モックRepositoryでServiceを単体テストする

Repository をインターフェースにしておくと、データベースを起動せずに業務ルールだけを数行で検証できます。

```ts
import { describe, expect, it } from 'vitest';
import { MemoService, type Memo, type MemoRepository } from './memo-service';

const makeInMemoryRepo = (): MemoRepository => {
  const items: Memo[] = [];
  return {
    findAll: async () => items,
    create: async (title) => {
      const memo = { id: crypto.randomUUID(), title };
      items.push(memo);
      return memo;
    },
  };
};

describe('MemoService', () => {
  it('同じタイトルの二重登録を 409 で拒否する', async () => {
    const service = new MemoService(makeInMemoryRepo());
    await service.createMemo('買い物');
    await expect(service.createMemo('買い物')).rejects.toMatchObject({ status: 409 });
  });
});
```

次章ではこの `MemoRepository` の本番実装として Cloudflare D1 を接続し、`@cloudflare/vitest-pool-workers` で実際の D1 に対する結合テストを書きます。
