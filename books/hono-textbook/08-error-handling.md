---
title: "エラーハンドリング設計"
---

API の品質は正常系よりも異常系の一貫性に表れます。あるルートはプレーンテキストで 404 を返し、別のルートは Zod の生エラーを返し、DB 障害ではスタックトレースがそのまま露出する状態では、クライアント実装が破綻しセキュリティリスクも高まります。

ここでは 4xx と 5xx の境界、統一エラーフォーマット、`HTTPException` と独自クラス `AppError` の設計、`app.onError()` / `app.notFound()` の挙動、そして Hono v5 の非 `Error` スロー自動ラップまでを詳しく整理します。

## 4xxと5xx・想定内エラーと想定外エラー

エラーはまず「誰に責任があるか」「想定していた失敗か」の2軸で切り分けます。

| 区分 | ステータス | 例 | クライアントへの応答方針 |
|---|---|---|---|
| 想定内（クライアント起因） | `400` / `401` / `403` / `404` / `409` / `422` | 入力不正、未認証、権限不足、データ未存在、重複登録 | 原因を修正できるよう明確な `code` と `message` を返す |
| 想定外（サーバー起因） | `500` / `503` / `504` | バグによる `TypeError`、DB 接続断、外部 API 障害 | 内部詳細を隠し、汎用メッセージのみ返す（詳細はログへ） |

## 統一エラーフォーマットの設計

本書では全エンドポイントの失敗レスポンスを次の JSON 形式に統一します。

```json
{
  "error": {
    "code": "MEMO_NOT_FOUND",
    "message": "指定されたメモが見つかりません",
    "details": []
  }
}
```

- `code`：クライアントや自動テストが分岐に使う安定した識別子（大文字スネークケース）。文言を変えても `code` が変わらなければクライアントは壊れない。
- `message`：人間が読んで状況を理解できる説明文。
- `details`：バリデーションエラー時のフィールド別詳細など、補足が必要なときだけ含める任意項目。

## 例外がapp.onError()へ集約される流れ

Hono では Middleware や Handler（さらにその先の Service や Repository）のどこで例外が投げられても、最も近い `app.onError()` へ集約されます。どのルートにも一致しなかったリクエストは `app.notFound()` が処理します。

```mermaid
flowchart TD
  Req["HTTP Request"] --> Match{"ルート一致?"}
  Match -- "なし" --> NF["app.notFound(c)<br/>404 NOT_FOUND"]
  Match -- "あり" --> Pipe["Middleware -> Handler -> Service"]
  Pipe -- "正常終了" --> OK["2xx Response"]
  Pipe -- "throw" --> OE["app.onError(err, c)"]
  OE --> C1{"AppError?"}
  C1 -- "Yes" --> R1["err.status + err.code + err.message"]
  C1 -- "No" --> C2{"HTTPException?"}
  C2 -- "Yes" --> R2["err.status + HTTP_ERROR"]
  C2 -- "No" --> R3["構造化エラーログ + 500 INTERNAL_ERROR"]
```

## HTTPExceptionのAPIと使いどころ

Hono 標準の `hono/http-exception` には `HTTPException` クラスが用意されています。`hono/jwt` や `hono/body-limit`、`hono/csrf` などの組み込み Middleware も内部でこのクラスを投げます。

```ts
import { HTTPException } from 'hono/http-exception';

// ステータスとメッセージを指定して投げる
throw new HTTPException(401, { message: 'トークンが無効です' });

// カスタム Response や原因例外（cause）を添えることもできる
throw new HTTPException(503, {
  message: '一時的に利用できません',
  cause: originalError,
});
```

`HTTPException` の `err.getResponse()` はデフォルトでプレーンテキストを返します。JSON API として形式を揃えたい場合は、`app.onError()` の中で `err instanceof HTTPException` を判定して統一 JSON へ変換します。

## 独自エラークラスAppErrorの設計

`HTTPException` には業務用の機械可読コード（`MEMO_NOT_FOUND` や `DUPLICATE_TITLE` など）を型安全に持つフィールドがありません。そこで業務エラー専用に薄い `AppError` クラスを1つ用意します。

```ts
// src/errors.ts
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class AppError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
```

Service 層や Handler 側では、問題を見つけた瞬間に `throw new AppError(404, 'MEMO_NOT_FOUND', 'メモが見つかりません')` と投げるだけで済みます。ステータスコードの型に `ContentfulStatusCode` を使うと、`c.json(..., err.status)` へそのまま型安全に渡せます。

## app.notFound()とapp.onError()の実装

`app.notFound()` と `app.onError()` は再利用しやすいように登録関数としてまとめておきます。

```ts
export const registerErrorHandlers = <E extends { Variables?: { requestId?: string } }>(
  app: Hono<E>,
) => {
  app.notFound((c) => {
    return c.json(
      { error: { code: 'NOT_FOUND', message: '指定されたリソースが見つかりません' } },
      404,
    );
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        },
        err.status,
      );
    }

    if (err instanceof HTTPException) {
      return c.json(
        { error: { code: 'HTTP_ERROR', message: err.message || 'リクエストを処理できません' } },
        err.status,
      );
    }

    console.error(
      JSON.stringify({
        level: 'error',
        requestId: c.get('requestId'),
        method: c.req.method,
        path: c.req.path,
        name: err.name,
        message: err.message,
        cause: err.cause,
        stack: err.stack,
      }),
    );

    return c.json(
      { error: { code: 'INTERNAL_ERROR', message: 'サーバー内部でエラーが発生しました' } },
      500,
    );
  });
};
```

なお第10章のように `app.route()` で子アプリを結合する場合、`onError` や `notFound` は **最上位の親アプリ** に1か所だけ登録します。子アプリごとに別々の `onError` を書くとエラー形式が分散しやすくなります。

## Hono v5の非Errorスロー自動ラップ

JavaScript では `throw 'failed'` や `throw { reason: 'timeout' }` のように `Error` インスタンス以外の値も投げられます。Hono v4 ではこれらが `app.onError()` を素通りして `app.fetch()` の外へ抜けてしまうケースがありました。

**Hono v5 では非 `Error` 値が投げられた場合も、Hono が自動で `Error` インスタンスへラップし、元の値を `err.cause` へ格納して `app.onError()` へ渡します**。上記の構造化ログのように `err.cause` まで記録しておけば、外部ライブラリが文字列やプレーンオブジェクトを投げた障害でも確実に追跡できます。

## 本番でやってはいけない2つのアンチパターン

### 1. 内部エラー情報をレスポンスへ返す

```ts
// NG: SQL 構文やテーブル名・スタックトレースが外部へ漏れる
app.onError((err, c) => {
  return c.json({ error: err.message, stack: err.stack }, 500);
});
```

500 エラーの詳細（`err.message`・`err.stack`・`err.cause`）はサーバーログだけに記録し、レスポンスへは固定の汎用メッセージだけを返します。ログへ第6章の `requestId` を一緒に出しておけば、ユーザーからの問い合わせ時に該当ログを即座に特定できます。

### 2. Handler 内で雑に try / catch してエラーを握りつぶす

```ts
// NG: どんな障害も 400 に丸め込んでしまい、500 の監視アラートが上がらない
app.post('/memos', async (c) => {
  try {
    const memo = await service.create(c.req.valid('json'));
    return c.json(memo, 201);
  } catch {
    return c.json({ error: { code: 'BAD_REQUEST', message: '失敗しました' } }, 400);
  }
});

// OK: そのまま上に流して app.onError() へ任せる（必要な変換だけ個別に行う）
app.post('/memos', async (c) => {
  const memo = await service.create(c.req.valid('json'));
  return c.json(memo, 201);
});
```

第2部でリクエスト・レスポンス・Context・Middleware・Zod バリデーション・エラーハンドリングの基礎部品がすべて揃いました。次章から第3部に入り、これらを使った最小 CRUD と、`app.request()` / `testClient()` による自動テストを学びます。
