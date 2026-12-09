---
title: "Hono JSXによるサーバーサイドHTML描画"
---

Hono は JSON API 専用フレームワークではありません。外部ライブラリを1つも追加せずに、TypeScript の **JSX 記法でサーバーサイド HTML（SSR）を描画するエンジン `hono/jsx`** を標準で内蔵しています。管理画面、メールプレビュー、軽量な Web サイト、HTMX や Islands と組み合わせた画面なら、React や Next.js を導入せずとも Hono だけで高速に構築できます。

ここでは `tsconfig.json` の設定、`c.html()` と XSS 対策、`hono/jsx-renderer` による共通レイアウトと型拡張、非同期コンポーネントと `<Suspense>` ストリーミング SSR、`<ErrorBoundary>`、`hono/css`、そして Hono v5 での JSX 型変更までを詳しく学びます。

## tsconfig.jsonの設定と基本コンポーネント

Hono JSX を有効にするには、`tsconfig.json` の `compilerOptions` に2行を足すだけです。

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "hono/jsx"
  }
}
```

ファイル拡張子を `.tsx` にすると、コンポーネント関数を書いてそのまま `c.html()` へ渡せます。型には `FC`（関数コンポーネント）、`PropsWithChildren`（`children` 付き Props）、`Child` を使います。

```tsx
import { Hono } from 'hono';
import type { FC, PropsWithChildren } from 'hono/jsx';

const Card: FC<PropsWithChildren<{ title: string }>> = ({ title, children }) => (
  <section class="card">
    <h2>{title}</h2>
    <div>{children}</div>
  </section>
);

const app = new Hono();

app.get('/memos', (c) => {
  const items = ['Hono v5 を試す', 'JSX で SSR する'];
  return c.html(
    <Card title="メモ一覧">
      <ul>
        {items.map((item) => (
          <li>{item}</li>
        ))}
      </ul>
    </Card>,
  );
});
```

HTML の属性名には React の `className` ではなく、標準の `class` を使える点も Hono JSX の手軽さです（`className` も互換のため動作します）。

## 自動エスケープとXSS対策（html / raw / dangerouslySetInnerHTML）

JSX の `{value}` に文字列を埋め込むと、Hono JSX は `<`・`>`・`&`・`"` を自動で HTML エスケープします。そのためユーザーが `<script>alert(1)</script>` と入力しても、ただの安全なテキストとして表示されます。

一方、信頼できる既知のマークアップだけをエスケープなしで出力したい場合は `hono/html` の `raw()` または `dangerouslySetInnerHTML` を使います。ただし **ユーザー入力を直接これらに渡すと即座に XSS 脆弱性になる** ため、必要な場合は必ずサニタイズ済みの HTML に限定します。

```tsx
// NG: ユーザー入力をそのまま dangerouslySetInnerHTML へ渡している
<div dangerouslySetInnerHTML={{ __html: userInput }} />

// OK: 通常の JSX 式として埋め込めば自動エスケープされる
<div>{userInput}</div>
```

## jsxRenderer()による共通レイアウトと型拡張

すべてのページで `<!DOCTYPE html><html><head>...` を繰り返し書くのは非効率です。`hono/jsx-renderer` を Middleware として登録すると、ルート側では `c.render(<Page />)` と中身だけを書けば共通レイアウトへ自動で包まれます。

```tsx
import { Hono } from 'hono';
import { jsxRenderer } from 'hono/jsx-renderer';

// c.render() の第2引数（title 等）へ型を付ける宣言マージ
declare module 'hono' {
  interface ContextRenderer {
    (content: string | Promise<string>, props?: { title?: string }): Response | Promise<Response>;
  }
}

const app = new Hono();

app.use(
  '*',
  jsxRenderer(
    ({ children, title }) => (
      <html lang="ja">
        <head>
          <meta charset="utf-8" />
          <title>{title ? `${title} | Memo App` : 'Memo App'}</title>
        </head>
        <body>{children}</body>
      </html>
    ),
    { docType: true }, // 先頭に <!DOCTYPE html> を自動付与
  ),
);

app.get('/', (c) => c.render(<h1>ホーム</h1>, { title: 'トップ' }));
```

`jsxRenderer` はサブルートへ入れ子（ネスト）で登録することもでき、管理画面配下 `/admin/*` だけにサイドバー付きレイアウトを重ねる、といった設計も自然に書けます。

## 非同期コンポーネントとSuspenseストリーミングSSR

Hono JSX のコンポーネントはそのまま `async` 関数にできます。DB や外部 API からデータを取る重いコンポーネントを `<Suspense>` で囲み、`jsxRenderer(..., { stream: true })` を有効にすると、ページの枠（HTML シェル）と `fallback` を先にブラウザへ送信し、データ取得が終わった部分からチャンクとして流し込めます。

```mermaid
flowchart LR
  Req["GET /dashboard"] --> R["jsxRenderer (stream: true)"]
  R -- "1. 即座に送信 (TTFB短縮)" --> Shell["HTML 外枠 + <p>集計中...</p>"]
  R -- "2. 非同期取得が完了" --> Chunk["完了した HTML を差し替え送信"]
```

```tsx
import { Suspense } from 'hono/jsx';

const MemoCount = async () => {
  await new Promise((r) => setTimeout(r, 300)); // DB 集計の想定
  return <p>現在のメモ数：42 件</p>;
};

app.get('/dashboard', (c) =>
  c.render(
    <main>
      <h1>ダッシュボード</h1>
      <Suspense fallback={<p>集計中...</p>}>
        <MemoCount />
      </Suspense>
    </main>,
    { title: 'ダッシュボード' },
  ),
);
```

## ErrorBoundaryによる局所的な障害隔離

外部 API の呼び出しに失敗したウィジェット1つのせいでページ全体が 500 エラーになるのを防ぎたいときは、`<ErrorBoundary>` で囲みます。子コンポーネント内で例外が投げられても、ページ全体は生かしたまま代替 UI を表示できます。

```tsx
import { ErrorBoundary } from 'hono/jsx';

<ErrorBoundary fallback={<p>統計の読み込みに失敗しました</p>}>
  <MemoCount />
</ErrorBoundary>
```

## 組み込みスタイルヘルパー（hono/css）

外部 CSS フレームワークを入れずにコンポーネント単位のスコープ付きスタイルを書きたいときは、標準の `hono/css`（`css`・`Style`・`cx`・`keyframes`）が使えます。`<head>` に `<Style />` を1つ置いておくだけで、使ったクラス定義だけが最小限の `<style>` タグとして出力されます。

```tsx
import { css, Style } from 'hono/css';

const badgeClass = css`
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  background: #eef2ff;
`;
```

## Hono v5でのJSX型変更（SignalLike）

Hono v5 では次章で学ぶ Signals を JSX 属性（`<a href={urlSignal}>` や `<button disabled={isBusy}>`）へ直接渡せるようになりました。これに伴い、**`JSX.IntrinsicElements` の属性型が `T | SignalLike<T>` へ拡張** されています。

自作のラッパーコンポーネントで `props.href` などに文字列メソッドを呼ぶ場合は、`typeof props.href === 'string'` で型を絞り込んでから操作してください。

次章ではブラウザ側で動くクライアント JSX（`hono/jsx/dom`）と、Hono v5 の目玉機能の1つである **Signals（`signal`・`computed`・`effect`・`batch`・`untracked`）** の仕組みと全 API を詳しく学びます。
