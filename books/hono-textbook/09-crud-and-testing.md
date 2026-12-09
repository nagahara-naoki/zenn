---
title: "CRUDの基本とapp.request()テスト"
---

Hono の大きな強みは HTTP サーバーを起動せずに `app.request()` でエンドポイントを直接テストできる点です。ここでは最小限のインメモリ CRUD を作り、Vitest で正常系と異常系を検証する基本パターンを学びます。

## サーバー不要で動くapp.request()

Hono のアプリは Web 標準の `Request` を受け取って `Response` を返す関数そのものです。そのためテストではポート番号の衝突やサーバー起動待ちを気にせず、関数呼び出しと同じ速さで API 全体を検証できます。

```mermaid
flowchart LR
  subgraph S1["従来のHTTPテスト"]
    T1["Test"] --> N1["ポート起動・HTTP通信"] --> A1["Server"]
  end
  subgraph S2["Honoのapp.request()テスト"]
    T2["Vitest"] --> A2["app.request('/memos')"] --> R2["Web標準 Response"]
  end
```

## テスト対象の最小CRUDアプリ

依存を増やさずテストの構造に集中できるよう、`Map` を使った小さなメモ API を `src/app.ts` に用意します。テストごとに独立した状態を作れるよう、関数 `createApp()` でアプリを生成するのがポイントです。

```ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './validate';

export type Memo = { id: string; title: string };

const createSchema = z.object({ title: z.string().trim().min(1).max(100) });

export const createApp = () => {
  const store = new Map<string, Memo>();
  const app = new Hono();

  app.get('/memos', (c) => c.json({ items: [...store.values()] }));

  app.post('/memos', validate('json', createSchema), (c) => {
    const memo: Memo = { id: crypto.randomUUID(), title: c.req.valid('json').title };
    store.set(memo.id, memo);
    return c.json(memo, 201);
  });

  app.delete('/memos/:id', (c) => {
    if (!store.delete(c.req.param('id'))) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'メモが見つかりません' } }, 404);
    }
    return c.body(null, 204);
  });

  return app;
};
```

## Vitestによる正常系・異常系テスト

`vitest` を開発依存として追加します。

```bash
pnpm add -D vitest
```

テストでは `POST` で作成したメモを `GET` と `DELETE` で確認する正常系に加え、不正入力（400）と存在しない ID（404）を必ず1ケースずつ押さえます。

```ts
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

describe('Memos API', () => {
  it('作成・取得・削除の一連の操作ができる', async () => {
    const app = createApp();

    const created = await app.request('/memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hono v5 を試す' }),
    });
    expect(created.status).toBe(201);
    const memo = await created.json<{ id: string; title: string }>();

    const deleted = await app.request(`/memos/${memo.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);
  });

  it('空タイトルは 400、存在しない ID は 404 を返す', async () => {
    const app = createApp();

    const invalid = await app.request('/memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    });
    expect(invalid.status).toBe(400);

    const missing = await app.request('/memos/unknown', { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });
});
```

`pnpm exec vitest run` を実行すると、数ミリ秒で全ケースが完了します。`app.request(path, init, env)` の第3引数には Cloudflare Workers の環境変数やバインディング（`c.env`）も直接渡せます。

アプリが大きくなると1つのファイルにルートを並べ続けるのは難しくなります。次章では `app.route()` によるファイル分割と、型推論を壊さない Handler 設計、さらに Hono v5 の新機能 `defineHandler()` を学びます。
