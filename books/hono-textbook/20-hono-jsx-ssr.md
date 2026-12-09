---
title: "Hono JSXによるサーバーサイドHTML描画"
---

Hono は JSON API だけでなく、React を導入しなくても JSX 記法でサーバーサイド HTML（SSR）を描画できます。型安全なコンポーネント設計、共通レイアウトの適用、`Suspense` によるストリーミング描画までを最小コードで確認します。

## tsconfig設定と最小コンポーネント

Hono JSX を使うには、`tsconfig.json` に次の2行を加えます。追加パッケージは不要です。

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "hono/jsx"
  }
}
```

拡張子を `.tsx` にすれば、コンポーネントをそのまま `c.html()` に渡して HTML を返せます。

```tsx
import { Hono } from 'hono';
import type { FC } from 'hono/jsx';

const MemoList: FC<{ items: string[] }> = ({ items }) => (
  <main>
    <h1>メモ一覧</h1>
    <ul>
      {items.map((title) => (
        <li>{title}</li>
      ))}
    </ul>
  </main>
);

const app = new Hono();

app.get('/memos', (c) => {
  return c.html(<MemoList items={['Hono v5 を試す', 'JSX で SSR する']} />);
});
```

JSX に埋め込んだ文字列は自動で HTML エスケープされるため、基本的な XSS を防げます。信頼できないユーザー入力を `dangerouslySetInnerHTML` に渡してはいけません。

## jsxRendererによる共通レイアウト

全ページで `<head>` やナビゲーションを毎回書く代わりに、`hono/jsx-renderer` を Middleware として登録し、`c.render()` で中身だけを描画します。

```tsx
import { jsxRenderer } from 'hono/jsx-renderer';

app.use(
  '*',
  jsxRenderer(({ children, title }) => (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <title>{title ?? 'Memo App'}</title>
      </head>
      <body>{children}</body>
    </html>
  )),
);

app.get('/', (c) => c.render(<h1>トップページ</h1>, { title: 'ホーム' }));
```

## 非同期コンポーネントとSuspenseストリーミング

Hono JSX のコンポーネントは `async` 関数として直接書けます。時間のかかるデータ取得を `<Suspense>` で囲み、`jsxRenderer(..., { stream: true })` を有効にすると、ヘッダーなどの枠を先にブラウザへ送信し、データが揃った部分から順に流し込めます。

```mermaid
flowchart LR
  Req["GET /dashboard"] --> R["jsxRenderer (stream: true)"]
  R -- "1. 先に送信" --> Shell["HTML 外枠 + fallback 表示"]
  R -- "2. DB取得完了後に送信" --> Chunk["Asyncコンポーネントの結果を差し込み"]
```

```tsx
import { Suspense } from 'hono/jsx';

const SlowStats = async () => {
  await new Promise((r) => setTimeout(r, 300));
  return <p>登録件数：42 件</p>;
};

app.get('/dashboard', (c) =>
  c.render(
    <Suspense fallback={<p>集計中...</p>}>
      <SlowStats />
    </Suspense>,
  ),
);
```

描画途中のエラーを局所的に捕捉したいときは `<ErrorBoundary fallback={<p>表示に失敗しました</p>}>` でコンポーネントを囲みます。

### Hono v5でのJSX型変更メモ

Hono v5 では次章で学ぶ Signals を JSX 属性へ直接渡せるようになったため、`JSX.IntrinsicElements` の属性型が `T | SignalLike<T>` になりました。自作コンポーネントで標準属性の型を参照し、文字列メソッドを呼ぶ前に型を絞り込む必要がある点だけ覚えておいてください。

次章ではブラウザ側で動くクライアント JSX（`hono/jsx/dom`）と、Hono v5 で実験的に追加されたリアクティブな状態管理 `hono/jsx/signal`（`signal`・`computed`・`effect`）を学びます。
