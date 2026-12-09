---
title: "Hono JSXによるサーバーサイドHTML描画"
---

Hono は JSON API 専用ではありません。追加ライブラリなしで JSX 記法を使ってサーバーサイドで HTML を高速に描画できる **`hono/jsx`** を標準搭載しています。管理画面、確認用 UI、HTML メール、ドキュメントページなどを TypeScript の型安全性を保ったまま組み立てられます。

`hono/jsx` のセットアップから、共通レイアウト（`jsxRenderer`）、非同期コンポーネントと `Suspense` ストリーミング描画、そしてセキュリティ上の注意点までを整理します。

## tsconfig.jsonの設定

`hono/jsx` を使うには `tsconfig.json` に次の2行を追加し、JSX を書くファイルの拡張子を `.tsx` にします。

```json:tsconfig.json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "hono/jsx"
  }
}
```

これで React をインストールしなくても、`.tsx` ファイル内の JSX が Hono 独自の軽量 JSX ランタイムへコンパイルされます。

## 関数コンポーネントとjsxRenderer()

すべてのページに `<html>` や `<head>` を繰り返し書く代わりに、`hono/jsx-renderer` ミドルウェアで共通レイアウトを定義できます。さらに Hono JSX はメタデータの自動巻き上げ（Metadata Hoisting）に対応しているため、子コンポーネントの中に書いた `<title>` や `<meta>` が自動的に `<head>` 内へ移動します。

```tsx:src/routes/ui.tsx
import { Hono } from 'hono';
import type { FC, PropsWithChildren } from 'hono/jsx';
import { jsxRenderer } from 'hono/jsx-renderer';
import type { Task } from '../types/task';

const TaskBadge: FC<{ completed: boolean }> = ({ completed }) => (
  <span>{completed ? '完了' : '未完了'}</span>
);

const TaskListPage: FC<PropsWithChildren<{ tasks: Task[] }>> = ({
  tasks,
  children,
}) => (
  <main>
    {/* この <title> は自動的に <head> 内へ巻き上げられる */}
    <title>タスク一覧 | Hono Task App</title>
    <h1>タスク一覧（{tasks.length}件）</h1>
    {children}
    <ul>
      {tasks.map((task) => (
        <li key={task.id}>
          {task.title} <TaskBadge completed={task.completed} />
        </li>
      ))}
    </ul>
  </main>
);

export const uiRoute = new Hono();

uiRoute.use(
  '*',
  jsxRenderer(({ children }) => (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body>{children}</body>
    </html>
  )),
);

uiRoute.get('/tasks', async (c) => {
  const tasks = await fetchInitialTasks();
  return c.render(<TaskListPage tasks={tasks} />);
});
```

`jsxRenderer` を通すと、`c.render(...)` を呼ぶだけで共通の HTML 骨格に包まれた `Content-Type: text/html` レスポンスが返ります。

## Async ComponentとSuspenseストリーミング描画

`hono/jsx` のコンポーネントはそのまま `async` 関数にできます。`c.html()` や `c.render()` で描画すると自動で `await` されますが、さらに `hono/jsx/streaming` の `Suspense` と `renderToReadableStream()` を組み合わせると、ページの枠組みを即座に送信し、時間のかかるデータ取得が完了した部分だけ後から流し込めます。

```mermaid
sequenceDiagram
  participant B as Browser
  participant H as Hono (SSR)
  participant DB as D1 / 外部API

  B->>H: GET /ui/dashboard
  H-->>B: HTML枠組み + Suspense fallback ("読み込み中...") を即送信
  H->>DB: Async Component がデータ取得
  DB-->>H: タスク一覧を返却
  H-->>B: 完了したHTMLチャンクをストリーム送信して差し替え
```

```tsx
import { Hono } from 'hono';
import { ErrorBoundary } from 'hono/jsx';
import { renderToReadableStream, Suspense } from 'hono/jsx/streaming';

const AsyncTaskStats = async () => {
  const stats = await loadHeavyStats();
  return <p>完了率: {stats.rate}%</p>;
};

const app = new Hono();

app.get('/ui/dashboard', (c) => {
  const stream = renderToReadableStream(
    <html lang="ja">
      <body>
        <h1>ダッシュボード</h1>
        <ErrorBoundary fallback={<p>集計の取得に失敗しました</p>}>
          <Suspense fallback={<p>集計を読み込み中...</p>}>
            <AsyncTaskStats />
          </Suspense>
        </ErrorBoundary>
      </body>
    </html>,
  );

  return c.body(stream, {
    headers: { 'Content-Type': 'text/html; charset=UTF-8' },
  });
});
```

## セキュリティとv5での型定義

Hono JSX を実務で使ううえで、2つの注意点があります。

まず `{task.title}` のようなテキスト埋め込みは自動で HTML エスケープされるためそのまま XSS になることはありませんが、`href={userUrl}` や `src={userUrl}` へ `javascript:alert(1)` が渡されるとそのまま出力されます。ユーザー入力を URL 属性へ渡すときは `https:` や `http:` などの許可プロトコルかを事前に検証します（生の HTML を差し込む `dangerouslySetInnerHTML` も信頼済み文字列以外には使いません）。

もう1点は Hono v5 の属性型です。次章で学ぶ Signals を直接 JSX 属性へ渡せるようになったため、`JSX.IntrinsicElements['a']` などの属性型が **`T | SignalLike<T>`** に広がりました。props から属性値を直接参照する場合は `typeof props.href === 'string'` のように型を絞り込んでから使います。

```tsx
import type { JSX } from 'hono/jsx';

const SafeLink = (props: JSX.IntrinsicElements['a']) => {
  const isExternal =
    typeof props.href === 'string' && props.href.startsWith('https://');
  return <a {...props} rel={isExternal ? 'noopener noreferrer' : undefined} />;
};
```

次章ではブラウザ側で動く軽量ランタイム `hono/jsx/dom` と、Hono v5 の新機能である Signals（`signal`・`computed`・`effect`）を使って、タスク管理 API とつながるインタラクティブな UI を作ります。
