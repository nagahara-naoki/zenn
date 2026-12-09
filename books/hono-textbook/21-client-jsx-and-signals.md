---
title: "クライアントJSXとSignals"
---

前章ではサーバー側で HTML を生成する `hono/jsx` を見ました。Hono はさらに、ブラウザ上でインタラクティブな UI を動かすクライアントランタイム **`hono/jsx/dom`** も備えています。バンドルサイズは Brotli 圧縮で約 2.8KB と軽量です。

Hono v5 では **`hono/jsx/signal`（Signals）** が新しく導入されました。v5 以降、Hono はクライアント側の状態管理として `useState` などの React 互換 Hooks への新機能追加を止め、`signal()`・`computed()`・`effect()` を使う方式を推奨しています。Signals の仕組みと使い分けを図解しながら、タスク管理 API と連携する軽量 UI を作ります。

:::message
`hono/jsx/signal` は Hono v5.0 時点で Experimental（実験的機能）です。コンポーネント内での細かな挙動は v5.x で調整される可能性がありますが、基本モデル（`signal` / `computed` / `effect`）は今後の Hono JSX の標準として設計されています。
:::

## signal・computed・effectの役割

Signals は値の変化を自動で追跡し、その値を読んでいる箇所だけを更新するリアクティブモデルです。中心となる API は次の5つです。

| API | 役割 | 例 |
|---|---|---|
| `signal(initial)` | 書き換え可能な状態の起点（`.value` で読み書き） | `const count = signal(0)` |
| `computed(fn)` | 他の Signal から自動計算される読み取り専用の派生値 | `const double = computed(() => count.value * 2)` |
| `effect(fn)` | 依存する Signal が変わるたびに走る副作用（クリーンアップ関数を返せる） | `effect(() => { document.title = ... })` |
| `batch(fn)` | 複数 Signal の更新を1回にまとめて通知する | `batch(() => { a.value = 1; b.value = 2; })` |
| `untracked(fn)` | 依存関係として追跡せずに値を読む（単体は `sig.peek()`） | `untracked(() => other.value)` |

タスク一覧画面を例にすると、状態と派生値と副作用のつながりは次のような依存グラフになります。

```mermaid
flowchart LR
  S1["signal: tasks<br/>タスク配列"] --> C1["computed: filteredTasks<br/>絞り込み済み一覧"]
  S2["signal: filter<br/>'all' | 'active' | 'done'"] --> C1
  S1 --> C2["computed: remainingCount<br/>未完了タスク数"]
  C1 --> View1["JSX リスト描画"]
  C2 --> View2["DOM テキスト直結<br/>残り {remainingCount} 件"]
  C2 --> Eff["effect()<br/>document.title を自動更新"]
```

`tasks.value` や `filter.value` を更新するだけで、関連する `computed` と `effect` と表示だけが自動的に再計算されます。React の `useEffect` や `useMemo` のように依存配列を手動で書く必要はありません。

## JSXへの渡し方による更新範囲の違い

Hono JSX の Signals で最も重要な設計ポイントが、Signal そのものを JSX に渡すか `.value` を読むかの違いです。

```mermaid
flowchart TD
  Update["Signal の値が更新される"] --> CaseA["書き方A: Signal をそのまま JSX へ渡す<br/>子要素 {remainingCount} / 属性 disabled={isSaving}"]
  Update --> CaseB["書き方B: コンポーネント内で .value を読む<br/>条件分岐 isLoading.value / 一覧 filteredTasks.value"]
  CaseA --> ResA["コンポーネント関数は再実行されない<br/>該当するテキストノード・属性だけを直接更新"]
  CaseB --> ResB["コンポーネント関数を再実行して<br/>DOM構造の切り替えを反映"]
```

テキストや属性の値を変えるだけなら Signal をそのまま渡します（`{remainingCount}`、`disabled={isSaving}`）。コンポーネント全体を再描画しないため高速です。条件分岐や一覧ループで DOM 構造自体を変えるときだけ `.value` を読みます（`filteredTasks.value.map(...)`）。

## タスク管理APIと連携するSignals UI

クライアント用コードでは `tsconfig.json`（または `vite.config.ts` の `esbuild.jsxImportSource`）に `"hono/jsx/dom"` を指定すると、さらに小さいバンドルが出力されます。

第16章の Hono RPC クライアントと組み合わせて、タスクの追加・完了切り替え・絞り込みができる軽量 UI を実装します。

```tsx:src/client/task-app.tsx
import { hc } from 'hono/client';
import { render } from 'hono/jsx/dom';
import { batch, computed, effect, signal } from 'hono/jsx/signal';
import type { AppType } from '../app';
import type { Task } from '../types/task';

const client = hc<AppType>('/');

function TaskApp() {
  const tasks = signal<Task[]>([]);
  const filter = signal<'all' | 'active' | 'done'>('all');
  const draftTitle = signal('');
  const isSubmitting = signal(false);

  // 派生値は computed で宣言する（依存配列は不要）
  const remainingCount = computed(
    () => tasks.value.filter((t) => !t.completed).length,
  );
  const filteredTasks = computed(() => {
    if (filter.value === 'active') return tasks.value.filter((t) => !t.completed);
    if (filter.value === 'done') return tasks.value.filter((t) => t.completed);
    return tasks.value;
  });

  // 副作用は effect で記述（アンマウント時に自動で破棄される）
  effect(() => {
    document.title = `未完了 ${remainingCount.value} 件 | Hono Tasks`;
  });

  // 初期データ取得
  effect(() => {
    let canceled = false;
    void (async () => {
      const res = await client.tasks.$get({ query: {} });
      if (!canceled && res.ok) {
        const data = await res.json();
        tasks.value = data.tasks;
      }
    })();
    return () => {
      canceled = true;
    };
  });

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    const title = draftTitle.peek().trim();
    if (!title) return;

    isSubmitting.value = true;
    try {
      const res = await client.tasks.$post({ json: { title } });
      if (res.ok) {
        const { task } = await res.json();
        // 複数 Signal の更新を 1 回の通知にまとめる
        batch(() => {
          tasks.value = [task, ...tasks.value];
          draftTitle.value = '';
        });
      }
    } finally {
      isSubmitting.value = false;
    }
  };

  const toggleTask = async (task: Task) => {
    const res = await client.tasks[':id'].$patch({
      param: { id: task.id },
      json: { completed: !task.completed },
    });
    if (res.ok) {
      const { task: updated } = await res.json();
      tasks.value = tasks.value.map((t) => (t.id === updated.id ? updated : t));
    }
  };

  return (
    <section>
      {/* Signal 直渡し：テキストと disabled 属性だけピンポイント更新 */}
      <p>残りタスク: {remainingCount} 件</p>

      <form onSubmit={handleSubmit}>
        <input
          type="text"
          value={draftTitle}
          onInput={(e) => {
            draftTitle.value = (e.target as HTMLInputElement).value;
          }}
          placeholder="新しいタスクを入力"
        />
        <button type="submit" disabled={isSubmitting}>
          追加
        </button>
      </form>

      <div>
        <button type="button" onClick={() => (filter.value = 'all')}>すべて</button>
        <button type="button" onClick={() => (filter.value = 'active')}>未完了</button>
        <button type="button" onClick={() => (filter.value = 'done')}>完了</button>
      </div>

      {/* 構造が変わるリスト描画は .value を読む */}
      <ul>
        {filteredTasks.value.map((task) => (
          <li key={task.id}>
            <label>
              <input
                type="checkbox"
                checked={task.completed}
                onChange={() => toggleTask(task)}
              />
              {task.title}
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

render(<TaskApp />, document.getElementById('root')!);
```

コンポーネント内で呼んだ `signal()`・`computed()`・`effect()` は初回レンダリング時に作られて保持され、コンポーネントのアンマウント時に `effect()` のクリーンアップが自動実行されます。呼び出し順で紐づけられるため、React Hooks と同じく条件分岐やループの中では呼ばずコンポーネントのトップレベルに並べて書きます。

## コンポーネント外Signalによる状態共有とSSRの注意点

モジュール直下（コンポーネントの外）に置いた Signal は、Props バケツリレーや Context なしで複数コンポーネント間（HonoX の異なる Islands 同士を含む）からそのまま共有できます。

```tsx:src/client/store.ts
import { computed, signal } from 'hono/jsx/signal';

export const selectedIds = signal<string[]>([]);
export const selectedCount = computed(() => selectedIds.value.length);
```

ただし同じコードをサーバーサイド描画（SSR）でも動かす場合は1つ重要なルールがあります。サーバー上ではモジュール直下の変数が全リクエストで共有されるため、Hono JSX は SSR 中にコンポーネント外 Signal への書き込みを無視し初期値のまま描画します。モジュール直下の Signal はブラウザ側のイベントハンドラー内でのみ書き換え、リクエスト固有の値はコンポーネント内で生成してください。

:::message
現在の `hono/jsx/signal` には2つの既知の制約があります。インラインの `style={{ color: colorSig }}` オブジェクト内には Signal を直接渡せないため `colorSig.value` を使います。また、大規模 SPA や複雑な状態遷移を要する画面では無理にすべてを Hono JSX で抱え込まず、React / Vue / Angular などと Hono RPC を組み合わせる選択肢も常に持っておきます。
:::

次章ではこれまで作ってきたすべての要素を1つのタスク管理 API として統合し、Hono v5 のもうひとつの柱である Agent-first 開発（Hono CLI・`AGENTS.md`・Hono Skills）の実践フローをまとめます。
