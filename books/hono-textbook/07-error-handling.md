---
title: "400、404、500をどう返し分けるか"
---

メモを開くと404が返ってきました。URLを直せば読めるのでしょうか。それともメモがすでに削除されたのでしょうか。

`src/crud.ts` に次の2つのリクエストを送ってみましょう。違いは `memo` の後に `s` があるかどうかだけです。

```sh
pnpm exec hono request /memo/42 src/crud.ts
pnpm exec hono request /memos/42 src/crud.ts
```

| パス | ステータス | `error.code` | 確認すること |
| --- | --- | --- | --- |
| `/memo/42` | 404 | `ROUTE_NOT_FOUND` | パスやHTTPメソッドに間違いがないか |
| `/memos/42` | 404 | `MEMO_NOT_FOUND` | 指定したIDのメモが今も存在するか |

`/memo/42` に一致するルートはありません。`/memos/42` ならルートには一致しますが、IDが `42` のメモはまだ保存されていません。

ステータスはどちらも404です。呼び出し側は本文の `error.code` を調べれば、URLを直すか、一覧を読み込み直すかを判断できます。

## `app.notFound()` とメモの404

`app.notFound()` で未定義のパスに返す応答を登録します。次は `createApp()` の冒頭と詳細取得ルートを抜き出した例です。

```ts
const store = new Map<string, Memo>()
const app = new Hono()
app.notFound((c) => c.json({ error: { code: 'ROUTE_NOT_FOUND' } }, 404))

app.get('/memos/:id', (c) => {
  const memo = store.get(c.req.param('id'))
  if (!memo) return c.json({ error: { code: 'MEMO_NOT_FOUND' } }, 404)
  return c.json(memo, 200)
})
```

ハンドラーの中から `c.notFound()` を呼んでも、`app.notFound()` に登録した共通の応答を返せます。今回はルートに一致したことが分かるように、メモが見つからない場合はハンドラーで `MEMO_NOT_FOUND` という専用のコードを返します。

## 400と500の使い分け

タイトルが空なら、利用者は入力を直して再送できます。データベースとの接続が途切れたときは、タイトルを書き直しても解決しません。エラーのステータスと本文は、呼び出し側が次に何をすればよいかを考えて決めます。

| 起きたこと | 応答の例 | 呼び出し側の対応 |
| --- | --- | --- |
| JSONの構文が不正 | `400 BAD_REQUEST` | 送信する本文を確認する |
| タイトルが空白 | `400 INVALID_TITLE` | タイトル欄に説明を表示する |
| 同じ利用者が同じタイトルを登録 | `409 DUPLICATE_TITLE` | 既存のメモを開くか別の名前を選ぶ |
| 処理中に予期しない例外が発生 | `500 INTERNAL_ERROR` | 失敗したことを伝え、調査できる情報を記録する |

表の409は第11章で追加します。今の `src/crud.ts` では同じタイトルを2回送ると別々のIDで保存されます。

`error.code` はプログラムが判定するための識別子です。「タイトルを入力してください」といった表示文は画面側で変えられます。複数の入力欄があれば、どの欄を修正すればよいかを配列で返す設計も考えられます。

### `INVALID_TITLE` と `BAD_REQUEST` の発生箇所

同じ400でも、どの時点で不備に気づくかによって応答を作る関数が変わります。第6章で試した2種類の入力を同じルートに送ってみましょう。

```sh
pnpm exec hono request /memos src/crud.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":" "}'
pnpm exec hono request /memos src/crud.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":'
```

1件目の `title` は文字列ですが、空白を除くと長さが0になります。ここで `INVALID_TITLE` を返すのは、`src/validation.ts` で `zValidator` に渡した関数です。

2件目にはタイトルの値も、JSONを閉じる `}` もありません。文字列の長さを調べる前に `HTTPException` が発生し、`src/errors.ts` の `onError` が `BAD_REQUEST` を返します。

画面には同じ入力エラーとして表示する場合でも、エラーコードを変えたいときは、この違いから編集するファイルを選べます。

## `app.onError()` が呼ばれる条件

`validateTitle` が400のJSONを返すと、そこで応答が決まります。`app.onError()` が呼ばれるのは、JSONを読み取れずにバリデーターが `HTTPException` を投げたときなど、例外が発生した場合です。

```mermaid
flowchart TD
  Start["リクエスト"] --> Match{"ルートがあるか"}
  Match -- "ない" --> N["app.notFound で404"]
  Match -- "ある" --> H["ミドルウェアとハンドラー"]
  H -- "応答を返す" --> R["その応答を使う"]
  H -- "例外を投げる" --> O["app.onError"]
  O --> T{"HTTPException か"}
  T -- "はい" --> K["指定されたステータスを扱う"]
  T -- "いいえ" --> E["詳細を外に出さず500"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class Match,H,O primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class R,K support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class Start neutral
  classDef caution fill:#FEF3C7,stroke:#D97706,color:#78350F
  class T caution
  classDef failure fill:#FEE2E2,stroke:#DC2626,color:#7F1D1D
  class N,E failure
```

サンプルでは `app.onError(onError)` で次の関数を登録しています。

```ts:src/errors.ts
import type { ErrorHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'

export const onError: ErrorHandler = (err, c) => {
  if (err instanceof HTTPException) {
    if (err.status === 400) {
      return c.json({ error: { code: 'BAD_REQUEST' } }, 400)
    }
    return err.getResponse()
  }
  console.error(c.req.method, c.req.path, err.name)
  return c.json({ error: { code: 'INTERNAL_ERROR' } }, 500)
}
```

`HTTPException` はHTTPのステータスや応答を持つ例外です。ステータスが400なら、本書の形式に合わせてJSONを作ります。

それ以外は `getResponse()` で例外に用意された応答を取り出します。認証用のミドルウェアなどが独自のヘッダーを必要とするためです。エラーの応答がすべて同じ形式のJSONになるとは限りません。

### その場で応答を返す場合と例外を投げる場合

入力欄の検証のように、その場で応答が決まる場合は `return c.json(...)` で十分です。保存処理の深いところで障害が起きた場合は、そこでHonoの `Context` を必要としないように、例外を呼び出し元へ伝える選択もできます。

v5で文字列など `Error` 以外の値を投げると、Honoはその値を `Error` に包んで `onError` に渡します。元の値は `err.cause` に入ります。調査のために読む場合も、リクエストの本文やトークンが含まれていないかを確認してから記録します。

## 練習　500の応答とログを比べる

`src/crud.ts` の `app.onError(onError)` の直後に、手元の確認用として次のルートを一時的に加えます。

```ts
app.get('/failure', () => {
  throw new Error('test connection failed')
})
```

`pnpm exec hono request /failure src/crud.ts` の応答本文に例外メッセージは含まれるでしょうか。

:::details 解答

500と `{"error":{"code":"INTERNAL_ERROR"}}` が返ります。例外メッセージは含まれません。`console.error()` の出力と、CLIが表示する `data.body` を分けて確認しましょう。試したらルートを取り除きます。

:::

[HonoのnotFoundとonError](https://hono.dev/docs/api/hono)・[HTTPException](https://hono.dev/docs/api/exception)
