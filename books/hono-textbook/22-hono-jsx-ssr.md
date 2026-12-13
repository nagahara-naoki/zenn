---
title: "Hono JSXでメモ一覧をHTMLにする"
---

「買い物」と「読書」を一覧にしてみましょう。ブラウザでAPIから受け取ったJSONを並べる方法もありますが、今回はHonoで一覧のHTMLを作って返します。

このようにサーバーで表示用のHTMLを作ることを **サーバーサイドレンダリング（SSR）** と呼びます。

まず `<b>` というタイトルを付けたメモを1件表示します。ブラウザは太字を指定するHTMLタグと区別できるでしょうか。

## タイトルに含まれる記号の表示

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)で、2通りのURLを指定します。`%3C` は `<` に、`%3E` は `>` に対応します。

```sh
pnpm exec hono request /memos src/page.tsx
pnpm exec hono request '/memos?title=%3Cb%3E' src/page.tsx
```

`data.headers` の `content-type` は `text/html; charset=UTF-8` です。`data.body` にある `li` の部分を比べます。

```html
<li>買い物</li>
<li>&lt;b&gt;</li>
```

HTMLでは `<` が `&lt;` に変わっています。ブラウザはこれを文字として読み、画面には `<b>` と表示します。このように、記号をタグの一部と解釈されない形に変換することをエスケープといいます。

ブラウザでも確認する場合は `pnpm exec tsx src/browser.ts` を実行し、[記号を含むタイトルのページ](http://127.0.0.1:3001/memos?title=%3Cb%3E)を開きます。第21章からサーバーを動かしたままなら、そのまま開けます。終了はCtrl+Cです。

## JSXでHTMLとデータを組み合わせる

`src/page.tsx` で `/memos` を処理する部分です。

```tsx
app.get('/memos', (c) => {
  const title = c.req.query('title') ?? '買い物'
  return c.html(
    <html lang="ja">
      <head><meta charset="utf-8" /><title>メモ</title></head>
      <body>
        <h1>メモ一覧</h1>
        <ul><li>{title}</li></ul>
      </body>
    </html>
  )
})
```

`<li>{title}</li>` のように、タグの中にJavaScriptの式を書ける構文がJSXです。TypeScriptから使うときはファイルの拡張子を `.tsx` にします。`c.html()` に渡すと、HonoがHTMLの応答を作ります。

冒頭の `??` は第4章でも使いました。タイトルを指定しない場合には「買い物」が表示されます。`?title=` のように空文字を渡すと、空の `li` が1つできます。

この例はURLから受け取った値をそのまま表示します。第6章でメモを作成するときに使った入力検証は行っていません。

### JSXを使うための設定

サンプルの `tsconfig.json` から、関係する設定を抜き出します。

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "hono/jsx"
  }
}
```

`react-jsx` はJSXをJavaScriptに変換する方式の名前です。変換後の関数をどこから読み込むかは `jsxImportSource` が決めます。ここでは `hono/jsx` を指定しています。

### 自動でエスケープされる範囲

`<li>{title}</li>` では、`title` に渡した文字列が要素のテキストとして扱われます。`raw()` や `dangerouslySetInnerHTML` を使うとHTMLとして直接挿入されるため、利用者が書いたタイトルは例のように文字列で渡します。

さらに、リンク先のURLを利用者に入力してもらうときには、使ってよいURLの種類も別に調べます。HTMLの記号をエスケープしても、どこへ移動してよいかまでは判断できないためです。

## 件数に応じて一覧を表示する

次に `src/list.tsx` を開きます。タイトルを指定しないときには案内を、複数渡したときにはメモの数だけ `li` を返します。

```sh
pnpm exec hono request /memos src/list.tsx
pnpm exec hono request '/memos?title=買い物&title=読書' src/list.tsx
```

最初の応答には「まだメモがありません」、次の応答には2つの `li` が入ります。この表示を作るのが `MemoList` です。`<MemoList ... />` のようにJSXから呼び出す関数をコンポーネントといいます。

```tsx
import { Hono } from 'hono'
import { jsxRenderer } from 'hono/jsx-renderer'

type Item = { id: string; title: string }

function MemoList({ items }: { items: Item[] }) {
  if (!items.length) return <p>まだメモがありません</p>
  return (
    <ul>
      {items.map((item) => <li key={item.id}>{item.title}</li>)}
    </ul>
  )
}
```

`items` が空であれば案内を返し、そうでなければ `map()` で各メモを1つずつ `li` に変換します。この関数に渡しているのはIDとタイトルだけです。URLから作ったデータでも、第13章の `items` でも同じ形で渡せます。

## 各ページで見出しを共有する

`src/list.tsx` の後半です。見出しとページの枠を `jsxRenderer()` に移しました。ルートは `c.render()` にその画面の中身を渡します。

```tsx
const app = new Hono()
app.use('*', jsxRenderer(({ children }) => (
  <html lang="ja">
    <head><meta charset="utf-8" /><title>メモ</title></head>
    <body><h1>メモ一覧</h1>{children}</body>
  </html>
)))
app.get('/memos', (c) => {
  const items = c.req.queries('title')?.map((title, i) => ({ id: String(i), title })) ?? []
  return c.render(<MemoList items={items} />)
})
export default app
```

第4章の `queries('title')` は同じ名前のパラメーターをまとめて読み取ります。`title` が1つもなければ `?? []` によって空の配列を渡すため、`MemoList` は0件の場合を扱えます。

ここで `String(i)` を使っているのは、この画面でだけ使う見本のデータにIDを付けるためです。保存済みのメモを並べ替える画面なら、順序で変わらないメモ自身のIDを使います。

### ルートからHTMLができるまで

```mermaid
flowchart TD
  url["?title=買い物&amp;title=読書"] --> values["queriesで2件を取得"]
  values --> list["MemoListがulとliを作る"]
  list --> layout["jsxRendererが見出しと本文を組み合わせる"]
  layout --> html["text/html で返す"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class values,list,layout primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class html support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class url neutral
```

`jsxRenderer` に渡した関数の `children` に、`c.render()` の中身が入ります。共通の見出しを変更するなら `jsxRenderer` を、0件のときの案内を変更するなら `MemoList` を探せば済みます。

## 一覧の文言と件数をテストする

```sh
pnpm exec vitest run test/list.test.ts
```

```ts:test/list.test.ts
import { expect, it } from 'vitest'
import app from '../src/list.tsx'

it('0件なら案内を返し、2件なら順番を保って文字として表示する', async () => {
  const empty = await app.request('/memos')
  expect(await empty.text()).toContain('まだメモがありません')
  const page = await app.request('/memos?title=買い物&title=%3Cb%3E')
  expect(page.headers.get('content-type')).toContain('text/html')
  expect(await page.text()).toContain('<ul><li>買い物</li><li>&lt;b&gt;</li></ul>')
})
```

このテストで比較するのは、0件のときの案内と2件のときの一覧です。共通の `head` に説明を追加しても、一覧の仕様が変わらなければテストは成功します。

ただし、`li` にクラスを付けると、表示するメモが同じでもHTMLの文字列は一致しなくなります。見た目の変更が多い画面なら、ブラウザで項目の数と文言を確かめる方法もあります。

### データの読み込み中に見出しを表示する

ここまでは、すべてのデータがそろってからHTMLを返しました。データベースから一覧を取得する場合も、まずはルートで `await` して、取得後の配列を `MemoList` に渡す方法が分かりやすいでしょう。

見出しだけでも先に表示したいときは、`hono/jsx/streaming` の `Suspense` と `renderToReadableStream()` を使う方法があります。読み込み中の表示を先に送り、非同期処理の完了後に中身を表示します。

子要素でエラーが起きた場合の代替表示は `ErrorBoundary` で用意できます。`Suspense` と `ErrorBoundary` はどちらも実験的な機能です。第21章と同じく、認証やステータスの決定は送信前に済ませておきます。

### 練習　検索結果が0件だったら

まだメモを作っていない場合と、検索したけれど見つからなかった場合で、別の案内を出したいとします。`items.length` だけで判断できるでしょうか。

:::details 解答

どちらも長さは0です。ルートで検索語の有無を確認し、`MemoList` へ `searching` のような値も渡します。検索中なら「条件に合うメモがありません」、それ以外なら「まだメモがありません」と表示できます。入力された検索語を案内に含める場合も、JSXの式に文字列として渡します。

:::

ここまでに作ったHTMLは、ブラウザが受け取った時点で表示が決まっています。第23章では画面を開いた後の入力に合わせて表示を更新します。

[Hono JSXの設定とサーバー側のレンダリング](https://hono.dev/docs/guides/jsx)・[JSX Renderer](https://hono.dev/docs/middleware/builtin/jsx-renderer)
