---
title: "空白だけのタイトルをどう防ぐか"
---

タイトルが空白だけの `{"title":"   "}` もJSONとしては正しいデータです。そのまま保存すると、一覧にタイトルの見えないメモが並びます。

メモAPIで受け付けるのは、**前後の空白を取り除いた後で1文字以上100文字以内**のタイトルです。

## メモを作成できない3つの例

まず、タイトルの前後に空白を入れたメモを `src/crud.ts` の作成ルートに送ります。`-X POST` でメソッドを、`-d` で本文を指定し、本文がJSONだと伝えるヘッダーを付けます。

```sh
pnpm exec hono request /memos src/crud.ts -X POST \
  -H 'Content-Type: application/json' -d '{"title":" 買い物 "}'
```

`data.body.title` には前後の空白を取り除いた `"買い物"` が入ります。`id` と `createdAt` はアプリが作った値です。

次に、`-d` の後の本文だけを変えてみましょう。

| 本文 | 読み取れたもの | ステータスと結果 |
| --- | --- | --- |
| `{"title":" 買い物 "}` | 文字列 | 201、`買い物` を保存 |
| `{"title":"   "}` | 空白だけの文字列 | 400、`INVALID_TITLE` |
| `{"title":123}` | 数値 | 400、`INVALID_TITLE` |
| `{"title":` | JSONとして読めない | 400、`BAD_REQUEST` |

失敗した3件はいずれも400ですが、理由が違います。空白だけの文字列や数値はJSONとして読めても、タイトルの条件を満たしません。最後の行はJSONの途中で終わっているので、タイトルを調べる前に失敗します。

## `c.req.json()` の戻り値と型引数

Hono v5で型引数を指定せずに `await c.req.json()` を呼ぶと、結果の型は `unknown` です。次は型エラーを確認するための抜粋です。

```ts
app.post('/memos', async (c) => {
  const body = await c.req.json()
  return c.json({ title: body.title }) // body は unknown
})
```

`unknown` は値の型がまだ分からないことを表します。文字列かもしれませんし、配列や `null` の可能性もあります。自分のフォームが毎回文字列を送っていても、別のクライアントが同じ形式で送るとは限りません。

`c.req.json<{ title: string }>()` と書けば型エラーは消えます。ただし、型引数を指定しても届いた値を検査するコードは生成されません。`{"title":123}` を送ると `title` は数値のままで、`body.title.trim()` を実行したときにエラーになります。

## Zodで受け付ける値を決める

本書のサンプルでは `zod` で入力の条件を定義し、`@hono/zod-validator` のミドルウェアをルートに登録して、実際に届いた値を検証します。

```ts:src/validation.ts
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'

export const memoInput = z.object({
  title: z.string().trim().min(1).max(100),
})

export const validateTitle = zValidator('json', memoInput, (result, c) => {
  if (!result.success) {
    return c.json({ error: { code: 'INVALID_TITLE' } }, 400)
  }
})
```

`z.string()` で文字列かどうかを確かめ、`trim()` で前後の空白を取り除いてから、`min(1)` で長さを調べます。

順番を逆にして `min(1).trim()` と書くとどうなるでしょう。空白3個のタイトルは長さ3と判定され、検証に成功します。その後で空白を取り除くので、保存する時点では空文字になってしまいます。

`zValidator` の第1引数は検証する場所、第2引数は条件をまとめたスキーマです。第3引数の関数は検証結果を受け取ります。失敗時にこの関数から応答を返すと、第5章で試したようにハンドラーは呼ばれません。

```mermaid
flowchart TD
  A["JSONの本文"] --> B{"構文を読めるか"}
  B -- "いいえ" --> E["400 BAD_REQUEST"]
  B -- "はい" --> C{"title を検証して空白を除く"}
  C -- "不正" --> F["400 INVALID_TITLE"]
  C -- "有効" --> D["c.req.valid で値を受け取る"]
  D --> G["保存して201"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class B,C primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class D,G support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class A neutral
  classDef failure fill:#FEE2E2,stroke:#DC2626,color:#7F1D1D
  class E,F failure
```

次は作成ハンドラーから、保存前にタイトルを読み取る部分を抜き出した例です。

```ts
app.post('/memos', validateTitle, (c) => {
  const { title } = c.req.valid('json')
  return c.json({ title }, 201)
})
```

空白を取り除いた後のタイトルを使うには `c.req.valid('json')` で値を読みます。`c.req.json()` をもう一度呼ぶと、空白が残った元の入力を読み取ってしまいます。

### JSONを送っても検証に失敗するとき

リクエストに `Content-Type: application/json` が付いているかを確認してください。HTTPの本文はバイトの並びです。HonoのJSON用バリデーターは本文を読む前にヘッダーで形式を判断します。

## 本文の形式に合わせた読み取り方

ボディを読むメソッドはすべて非同期（`Promise`）です。送信される `Content-Type` に合わせて選びます。

| メソッド | 主な `Content-Type` | 戻り値型 | 用途 |
|---|---|---|---|
| `c.req.json<T>()` | `application/json` | `Promise<unknown>`（型引数なし時） | JSON API の入力 |
| `c.req.text()` | `text/plain` など | `Promise<string>` | テキストの読み取り |
| `c.req.parseBody()` | `application/x-www-form-urlencoded` / `multipart/form-data` | `Promise<BodyData>` | HTML フォーム送信・ファイルアップロード（`File`） |
| `c.req.arrayBuffer()` / `blob()` | バイナリ全般 | `Promise<ArrayBuffer>` / `Promise<Blob>` | 画像・PDF・バイナリ処理 |

### URLのIDと本文を一緒に検証する

メモを更新するにはURLのIDと本文のタイトルが両方必要です。IDにUUIDを使う例では、次のようにバリデーターを組み合わせます。

```ts
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'

const paramSchema = z.object({ id: z.uuid() })
const bodySchema = z.object({ title: z.string().trim().min(1).max(100) })

const app = new Hono()

app.patch(
  '/memos/:id',
  zValidator('param', paramSchema),
  zValidator('json', bodySchema),
  (c) => {
    const { id } = c.req.valid('param')
    const { title } = c.req.valid('json')
    return c.json({ id, title })
  },
)
```

ここでもJSONは `Content-Type: application/json` を付けて送ります。ヘッダー自体を検証する場合は `zValidator('header', schema)` を使います。検証するときのキーは `x-api-key` のように小文字で指定します。

### optional() と nullable() の違い

メモに任意の説明文 `description` を追加するとします。タイトルだけを直すときに、元の説明文まで消えては困ります。そこで、説明文のキーを省略してよいか、`null` を受け付けるかを分けて決めます。

| 入力 | スキーマに加える指定 | この例の更新処理 |
| --- | --- | --- |
| `{}` | `.optional()` でキーの省略を許す | 説明文を変更しない |
| `{"description":null}` | `.nullable()` で `null` を許す | 説明文を消す |
| `{"description":"明日まで"}` | `z.string()` で文字列を検証する | 説明文を置き換える |

3つとも受け付けるスキーマは `z.string().nullable().optional()` です。省略したときに元の値を残す処理は、検証後にメモを更新するコードに書きます。

:::details Hono標準のvalidator()で同じ流れを確かめる

`validator()` の関数から値を返すと、後続のハンドラーはその値を `c.req.valid()` で読めます。次は必須チェックだけの例です。

```ts
import { validator } from 'hono/validator'

app.post(
  '/memos',
  validator('json', (value, c) => {
    const title = typeof value === 'object' && value !== null &&
      'title' in value && typeof value.title === 'string'
      ? value.title.trim()
      : ''
    if (!title) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'title は必須です' } }, 400)
    }
    return { title }
  }),
  (c) => {
    const { title } = c.req.valid('json') // { title: string } と推論される
    return c.json({ title }, 201)
  },
)
```

:::

## 練習　100文字のタイトルと前後の空白

タイトルに「あ」を100個並べ、前後に空白を1つずつ加えます。送る時点では102文字です。最初のコマンドで送信用のJSONを作り、シェル変数 `body` に入れます。次のコマンドでPOSTしてみましょう。

```sh
body=$(node -p "JSON.stringify({title: ' ' + 'あ'.repeat(100) + ' '})")
pnpm exec hono request /memos src/crud.ts -X POST \
  -H 'Content-Type: application/json' -d "$body"
```

次に `repeat(100)` を `repeat(101)` に変え、1行目からやり直します。

:::details 解答

最初は空白を取り除くと100文字なので201になります。2回目は取り除いた後も101文字あるため400になります。

なお、JavaScriptの `string.length` が数えるのはUTF-16コード単位です。見た目は1文字の絵文字でも長さが2以上になることがあります。第23章の画面でも同じ数え方を使います。

:::

[Honoのバリデーション](https://hono.dev/docs/guides/validation)・[v5で変わったJSONの型](https://hono.dev/docs/guides/migrating-to-v5)
