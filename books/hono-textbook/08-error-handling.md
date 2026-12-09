---
title: "エラーハンドリング設計"
---

API の使いやすさは正常系よりも異常系の一貫性で決まります。404・入力エラー・認証失敗・予期しない障害のすべてを同じ構造で返せるように、`app.onError()` と `app.notFound()` を中心としたエラー設計を整えます。

## 統一エラーフォーマット

本書ではすべての失敗レスポンスを次の JSON 構造で統一します。

```json
{
  "error": {
    "code": "MEMO_NOT_FOUND",
    "message": "指定されたメモが見つかりません",
    "details": []
  }
}
```

機械が分岐に使う安定した識別子 `code`、人や画面表示に使う `message`、複数項目の検証エラーなど補足が必要なときだけ付ける `details` の3要素です。

## 例外が集約される流れ

Hono では Handler や Middleware の中で例外が投げられると、最も近い `app.onError()` へ集約されます。どのルートにも一致しなかったリクエストは `app.notFound()` が受け取ります。

```mermaid
flowchart TD
  Req["HTTP Request"] --> Route{"ルート一致?"}
  Route -- "なし" --> NF["app.notFound()<br/>404 NOT_FOUND"]
  Route -- "あり" --> H["Middleware / Handler"]
  H -- "正常終了" --> OK["2xx Response"]
  H -- "throw" --> OE["app.onError(err, c)"]
  OE --> C1{"AppError?"}
  C1 -- "Yes" --> R1["指定 status + code"]
  C1 -- "No" --> C2{"HTTPException?"}
  C2 -- "Yes" --> R2["err.status + HTTP_ERROR"]
  C2 -- "No" --> R3["ログ出力 + 500 INTERNAL_ERROR"]
```

## AppError・HTTPException・app.onErrorの実装

業務上のエラー（リソース未存在や重複など）を表す小さなクラス `AppError` を用意し、`app.onError()` で3種類の例外を振り分けます。

```ts
import { Hono } from 'hono';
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

続いて `app.onError()` と `app.notFound()` をアプリに登録します。

```ts
const app = new Hono();

app.notFound((c) => {
  return c.json(
    { error: { code: 'NOT_FOUND', message: '指定されたリソースが見つかりません' } },
    404,
  );
});

app.onError((err, c) => {
  if (err instanceof AppError) {
    return c.json(
      { error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } },
      err.status,
    );
  }
  if (err instanceof HTTPException) {
    return c.json(
      { error: { code: 'HTTP_ERROR', message: err.message } },
      err.status,
    );
  }
  console.error('Unhandled error:', err);
  return c.json(
    { error: { code: 'INTERNAL_ERROR', message: 'サーバー内部でエラーが発生しました' } },
    500,
  );
});
```

Handler 側では `throw new AppError(404, 'MEMO_NOT_FOUND', 'メモが見つかりません')` と投げるだけで、ステータスコードも JSON 形式も自動で揃います。Hono 標準の `hono/jwt` や `hono/body-limit` が投げる `HTTPException` も `app.onError()` で同じ JSON 形式へ変換されます。

## 500エラーで内部情報を漏らさない

予期しない例外（データベース接続断や `TypeError` など）が起きたとき、`err.message` やスタックトレースをそのままレスポンスへ返してはいけません。テーブル名やライブラリ構成が外部へ漏れる原因になります。サーバーのログには `err` の詳細（第6章の `requestId` があれば一緒に）を記録し、クライアントには汎用メッセージだけを返します。

### Hono v5の非Errorスローの扱い

JavaScript では文字列や数値など `Error` 以外の値も `throw` できます。Hono v5 では `Error` 以外が投げられた場合でも、Hono が `Error` インスタンスへラップし、元の値を `err.cause` に格納したうえで `app.onError()` へ渡すようになりました。予期しないスローでも確実に `app.onError()` で捕捉し、`err.cause` から原因を追跡できます。

これでリクエスト・Middleware・Zod 検証・エラー設計という基本部品が揃いました。次章から第3部に入り、最小の CRUD API を通じて `app.request()` による高速なテスト手法を学びます。
