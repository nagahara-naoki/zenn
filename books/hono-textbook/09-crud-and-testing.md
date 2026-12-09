---
title: "CRUDの基本とapp.request()テスト"
---

ここまで学んだ Routing・Request / Response・Zod バリデーション・統一エラー処理を組み合わせると、実務でもそのまま通用する REST CRUD API の原型ができます。さらに Hono の大きな強みである `app.request()` と `testClient()` を使えば、HTTP サーバーを立ち上げずに高速な自動テストを書けます。

ここでは REST CRUD 設計の基本ルール、テストしやすいアプリの作り方、`app.request()` の全引数、`testClient()` による型安全なテストまでを詳しく確認します。

## REST CRUD設計の基本ルール

最小のメモ API（リソース名 `memos`）を例に、5つの基本操作の対応を確認します。

| 操作 | メソッドとパス | 成功ステータス | レスポンス例 |
|---|---|---|---|
| 一覧取得 | `GET /memos` | `200 OK` | `{ items: [...] }` |
| 詳細取得 | `GET /memos/:id` | `200 OK` / `404` | `{ id, title, createdAt }` |
| 新規作成 | `POST /memos` | `201 Created` | `{ id, title, createdAt }` |
| 部分更新 | `PATCH /memos/:id` | `200 OK` / `404` | `{ id, title, createdAt }` |
| 削除 | `DELETE /memos/:id` | `204 No Content` / `404` | ボディなし |

JSON のフィールド名は `camelCase`（`createdAt` など）で揃え、日時はタイムゾーン付きの ISO 8601 文字列（`new Date().toISOString()`）に統一しておくとクライアント側で扱いやすくなります。

## テストしやすいアプリ生成関数（createApp）

テストごとに独立したまっさらな状態を作るため、モジュールトップレベルで状態を共有するのではなく、**`createApp()` 関数の中でストアと `Hono` インスタンスを生成** します。

```ts
// src/app.ts
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './validate';
import { AppError, registerErrorHandlers } from './errors';

export type Memo = { id: string; title: string; createdAt: string };

const createSchema = z.object({ title: z.string().trim().min(1).max(100) });
const updateSchema = z.object({ title: z.string().trim().min(1).max(100) });

export const createApp = () => {
  const store = new Map<string, Memo>();
  const app = new Hono();
  registerErrorHandlers(app);

  return app
    .get('/memos', (c) => c.json({ items: [...store.values()] }))
    .get('/memos/:id', (c) => {
      const memo = store.get(c.req.param('id'));
      if (!memo) throw new AppError(404, 'MEMO_NOT_FOUND', 'メモが見つかりません');
      return c.json(memo);
    })
    .post('/memos', validate('json', createSchema), (c) => {
      const memo: Memo = {
        id: crypto.randomUUID(),
        title: c.req.valid('json').title,
        createdAt: new Date().toISOString(),
      };
      store.set(memo.id, memo);
      return c.json(memo, 201);
    })
    .patch('/memos/:id', validate('json', updateSchema), (c) => {
      const existing = store.get(c.req.param('id'));
      if (!existing) throw new AppError(404, 'MEMO_NOT_FOUND', 'メモが見つかりません');
      const updated = { ...existing, title: c.req.valid('json').title };
      store.set(updated.id, updated);
      return c.json(updated);
    })
    .delete('/memos/:id', (c) => {
      if (!store.delete(c.req.param('id'))) {
        throw new AppError(404, 'MEMO_NOT_FOUND', 'メモが見つかりません');
      }
      return c.body(null, 204);
    });
};
```

このように `createApp()` がメソッドチェーンされたアプリを返すと、テスト間でデータが干渉せず、後述する `testClient()` の型推論もそのまま活きます。

## サーバー不要で動くapp.request()のAPI詳解

従来の Web フレームワークのテストでは、ランダムポートで HTTP サーバーを起動し、`supertest` などでソケット通信を行う必要がありました。Hono では `app.request()` が内部で Web 標準の `Request` を生成して `app.fetch()` を直接呼ぶため、ソケットもポートも不要です。

```mermaid
flowchart LR
  subgraph S1["従来のHTTPテスト"]
    T1["Test"] --> N1["ポート起動・TCP通信"] --> A1["Server"]
  end
  subgraph S2["Honoのテスト"]
    T2["Vitest"] --> A2["app.request() / testClient()"] --> R2["Web標準 Response"]
  end
```

`app.request()` は最大4つの引数を取ります。

```ts
app.request(
  input,        // 第1引数: '/memos' のようなパス文字列、または標準 Request インスタンス
  requestInit?, // 第2引数: { method, headers, body }（fetch と同じ RequestInit）
  env?,         // 第3引数: c.env へ渡す Bindings モック（例: { JWT_SECRET: 'test-secret' }）
  executionCtx? // 第4引数: Workers の ExecutionContext モック（waitUntil 検証時など）
);
```

第3引数の `env` は特に重要で、Cloudflare Workers の環境変数やシークレットを使うルートでも、テスト側から `{ API_ENV: 'test', JWT_SECRET: 'dev-secret' }` を直接注入して検証できます。

## Vitestによる正常系・異常系テスト

まず `vitest` を開発依存としてインストールします。

```bash
pnpm add -D vitest
```

テストでは正常系（作成 → 取得 → 更新 → 削除）だけでなく、バリデーションエラー（400）と存在しない ID（404）のエラー JSON 形式まで必ず検証します。

```ts
// src/app.test.ts
import { describe, expect, it } from 'vitest';
import { createApp, type Memo } from './app';

describe('Memos API (app.request)', () => {
  it('作成・取得・更新・削除の一連の CRUD が動く', async () => {
    const app = createApp();

    const createRes = await app.request('/memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '最初のメモ' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Memo;

    const patchRes = await app.request(`/memos/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '更新後のメモ' }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as Memo).title).toBe('更新後のメモ');

    const deleteRes = await app.request(`/memos/${created.id}`, { method: 'DELETE' });
    expect(deleteRes.status).toBe(204);
  });

  it('空タイトルは 400、未存在 ID は 404 の統一エラーを返す', async () => {
    const app = createApp();

    const invalid = await app.request('/memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '   ' }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });

    const missing = await app.request('/memos/no-such-id');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      error: { code: 'MEMO_NOT_FOUND' },
    });
  });
});
```

## testClient()による型安全なテスト

Hono には `app.request()` のほかに、型推論付きでルートを呼べる `hono/testing` の `testClient()` があります。第16章の Hono RPC（`hc`）と同じインターフェースでテストを書けるため、パス文字列や JSON キーの打ち間違いをコンパイル時に検出できます。

```ts
import { testClient } from 'hono/testing';
import { describe, expect, it } from 'vitest';
import { createApp } from './app';

describe('Memos API (testClient)', () => {
  it('型安全に POST と GET を検証できる', async () => {
    const client = testClient(createApp());

    const postRes = await client.memos.$post({
      json: { title: 'testClient で作成' },
    });
    expect(postRes.status).toBe(201);
    const created = await postRes.json(); // 型が自動推論される

    const getRes = await client.memos[':id'].$get({
      param: { id: created.id },
    });
    expect(getRes.status).toBe(200);
  });
});
```

### app.request() と testClient() の使い分け

2つのテスト API は得意分野が異なります。

| 観点 | `app.request()` | `testClient()` |
|---|---|---|
| 向いているケース | 壊れた JSON・不正な型・未定義パス（404）・生ヘッダーのテスト | 正常系の入出力・パスやスキーマ変更への追従テスト |
| 型チェック | 自由な生リクエストを送れる | ルート定義に基づく厳密な型補完が効く |
| 前提条件 | どんな書き方の `Hono` でも動く | メソッドチェーンで型を蓄積した `Hono` が必要 |

「正常系は `testClient()` で型安全に書き、壊れた入力や異常系は `app.request()` で生リクエストを送る」と組み合わせるとテストの抜け漏れが減ります。

インメモリの `Map` はプロセス再起動や Workers のリクエスト終了でデータが消えるため、本番ではデータベースが必要です。その準備として、次章では大きくなったルート定義を型推論を保ったまま分割する手法と、Hono v5 の新 API `defineHandler()` を学びます。
