---
title: "Signalsでタイトルの残り文字数を表示する"
---

タイトルに「買い物」と入力すると、すぐ下に「残り97文字」と表示されます。文字を消すと残りが増え、空にするとプレビューのボタンが押せなくなります。

残り文字数とボタンの状態は、どちらも入力中のタイトルから決まります。ここでは **Signals** を使い、タイトルが変わるたびに2つの表示を更新します。Hono v5.0.1の `hono/jsx/signal` は実験的な機能です。

## 入力とプレビューのタイミング

第1章の[サンプル](https://github.com/nagahara-naoki/zenn/tree/main/examples/hono-v5#readme)から次のコマンドを実行し、ターミナルに表示されたローカルURLを開きます。第22章のサーバーは不要です。

```sh
pnpm ui
```

「買い物」と入力してプレビューを押したら、入力欄に「リスト」と書き足してください。残り文字数はすぐに94文字に変わります。ところが下のプレビューは「買い物」のままです。もう一度ボタンを押すと「買い物リスト」に変わります。

| 操作 | 残りの表示 | ボタン | プレビュー |
| --- | --- | --- | --- |
| 画面を開く | 残り100文字 | 押せない | 空 |
| 「買い物」と入力 | 残り97文字 | 押せる | 空 |
| プレビューを押す | 残り97文字 | 押せる | 買い物 |
| 「リスト」を追加 | 残り94文字 | 押せる | 買い物 |
| 再びプレビューを押す | 残り94文字 | 押せる | 買い物リスト |

この画面は入力を試すためのものです。プレビューを押してもAPIには送信しません。ページを再読み込みすると初期状態に戻ります。

## 入力中の値と確定した値

`ui/main.tsx` の上半分を見ます。

```tsx
/** @jsxImportSource hono/jsx/dom */
import { render } from 'hono/jsx/dom'
import { computed, signal } from 'hono/jsx/signal'

function Editor() {
  const title = signal('')
  const remaining = computed(() => 100 - title.value.trim().length)
  const hint = computed(() => remaining.value < 0
    ? Math.abs(remaining.value) + '文字超えています'
    : '残り' + remaining.value + '文字')
  const invalid = computed(() => remaining.value < 0 || remaining.value === 100)
  const preview = signal('')
```

`signal('')` は空文字列を初期値として、後から読み書きできる値を作ります。`title` には入力中の文字列を、`preview` には最後にボタンを押したときの文字列から前後の空白を取り除いたものを保存します。後から文字を書き足してもプレビューを変えずに済むように、2つの値を分けています。

残り文字数はタイトルから計算できるので、別に保存する必要はありません。`computed()` に計算式を渡すと、式の中で読んでいる値が変わるたびに再計算されます。「買い物」をすべて消したときの変化を図でたどってみましょう。

```mermaid
flowchart TD
  input["入力欄が空になる"] --> title["title が空文字列になる"]
  title --> left["remaining は 100"]
  left --> hint["残り100文字"]
  left --> invalid["ボタンを無効にする"]
  buttonPress["クリックした時点の値"] --> preview["プレビュー"]
  classDef primary fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  class title,left primary
  classDef support fill:#CCFBF1,stroke:#0F766E,color:#134E4A
  class hint,preview support
  classDef neutral fill:#F8FAFC,stroke:#64748B,color:#0F172A
  class input,buttonPress neutral
  classDef caution fill:#FEF3C7,stroke:#D97706,color:#78350F
  class invalid caution
```

`remaining` は残り文字数、`hint` は表示する文、`invalid` はボタンを無効にするかどうかを表します。

入力が空なら残りは100文字で、ボタンは押せません。ちょうど100文字入力したときは残り0文字で、ボタンを押せます。ここで0も無効にすると、99文字までしかプレビューできなくなります。

## `onInput` と `onClick` の役割

次は `Editor` の `return` 以降です。最後の `render()` で、`ui/index.html` の `<main id="root">` を表示先に指定します。

```tsx
  return (
    <>
      <h1>新しいメモ</h1>
      <p id="rule">前後の空白を除き、1〜100文字で入力してください。</p>
      <label>
        タイトル
        <input aria-describedby="rule" onInput={(event) => {
          if (event.currentTarget instanceof HTMLInputElement) {
            title.value = event.currentTarget.value
          }
        }} />
      </label>
      <p aria-live="polite">{hint}</p>
      <button disabled={invalid} onClick={() => { preview.value = title.value.trim() }}>
        プレビュー
      </button>
      <p>{preview}</p>
    </>
  )
}

render(<Editor />, document.getElementById('root')!)
```

`onInput` で書き換えるのは `title.value` だけです。残り文字数の計算やボタンを有効にする処理をここに書き足す必要はありません。

`onClick` では `title.value` の前後の空白を取り除き、`preview.value` に代入します。後から `title` が変わってもクリックの処理は再実行されません。これが「リスト」と書き足したときにプレビューが「買い物」のままだった理由です。

### `{hint}` と `{hint.value}` の違い

`<p>{hint}</p>` ではSignalをそのまま渡しています。Honoのクライアント側JSXは、それが変わると該当するテキストを更新します。`disabled={invalid}` は同じ仕組みで属性を更新します。

コンポーネントを描画する途中で `.value` を読む書き方もあります。たとえば次の2行に置き換えてみてください。

```tsx
<p aria-live="polite">{hint}</p>
{remaining.value < 0 && <p>タイトルを短くしてください。</p>}
```

2行目は値によって段落そのものが出たり消えたりします。描画中に `.value` を読むと、その値が変わるたびにコンポーネントが再実行されます。`onInput` と `onClick` が値を読み書きするのは、描画が終わった後に利用者が操作したときです。

`signal()` や `computed()` をコンポーネントの中で使う場合は、呼び出し順をそろえます。条件分岐の内側でSignalを作ると、前の描画と同じ順序で値を対応付けられなくなります。表示を切り替えるときは、例のようにJSX側で条件を指定します。

## 画面とサーバーで文字数をそろえる

入力欄には空白を含めて入力した文字列を残し、文字数を計算するときだけ前後の空白を取り除きます。次の入力で `title.value.trim().length` の値と画面の表示を比べてみましょう。

| 入力 | 判定に使う長さ | 表示 | ボタン |
| --- | ---: | --- | --- |
| 空白だけ | 0 | 残り100文字 | 無効 |
| ` 買い物 ` | 3 | 残り97文字 | 有効 |
| 「あ」を100個 | 100 | 残り0文字 | 有効 |
| 「あ」を101個 | 101 | 1文字超えています | 無効 |
| 🍎 | 2 | 残り98文字 | 有効 |

最後の行の🍎は見た目には1文字です。JavaScriptの `length` はUTF-16のコード単位で数えるので、長さは2になります。第6章のZodも同じ数え方をしています。

利用者にとっての1文字を単位にしたい場合は、絵文字や結合文字をどう扱うか決め、画面とAPIの両方を変更します。画面側だけ数え方を変えると、ちょうど100文字まで入力できたのに保存すると400になる、といった問題が起きます。

### `effect()` でブラウザのタブ名を変える

残り文字数のように計算だけで決まる値には `computed()` を使えます。ブラウザのタブ名のように、入力に合わせて外部の状態を変えたいときは `effect()` が使えます。

`hono/jsx/signal` から `effect` も読み込み、`Editor` の `return` の前に次のコードを置きます。

```ts
effect(() => {
  const previous = document.title
  document.title = hint.value + ' | メモ'
  return () => { document.title = previous }
})
```

返した関数は次の実行前や処理を終了するときに使われます。コンポーネントを画面から外すと、その中で登録した `effect` は解除されます。保存のように利用者が押したときだけ行う処理には、プレビューと同じくクリックのイベントが適しています。

### サーバーで描画する場合の注意点

`ui/main.tsx` の冒頭で `@jsxImportSource hono/jsx/dom` を指定すると、このファイルのJSXがブラウザ向けに変換されます。サーバーでJSXをHTMLに変換しただけでは、入力イベントを受け取る処理は動きません。ブラウザで読み込むJavaScriptが必要です。

サーバー側のSignalは描画時点の値として扱われ、コンポーネント内の `effect()` は実行されません。モジュールの先頭に変数を作ると、複数のリクエストでその変数が共有されることがあります。今回のような利用者ごとの下書きは、ブラウザで開いた編集画面の中に保存します。

## 練習　入力と同時にプレビューを変える

ボタンを押さずに現在のタイトルを表示する仕様に変えてください。覚えておく値はいくつになりますか。

:::details 解答

入力中の `title` だけです。`const preview = signal('')` を `const preview = computed(() => title.value.trim())` に変え、プレビューのボタンを取り除きます。`<p>{preview}</p>` はそのまま使えます。ボタンを取り除いたら、使わなくなった `invalid` の定義も削除します。

:::

Ctrl+Cでサーバーを止め、`pnpm build` を実行するとブラウザ向けのファイルが出力されます。ビルドだけでは入力時の動作までは確認できないので、変更後も上の表にある入力を試してください。

[Hono Signalsの使い方](https://hono.dev/docs/guides/jsx-signal)・[クライアントで動かすJSX](https://hono.dev/docs/guides/jsx-dom)
