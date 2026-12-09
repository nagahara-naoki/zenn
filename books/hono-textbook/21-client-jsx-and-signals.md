---
title: "クライアントJSXとSignals"
---

前章ではサーバー側で HTML を生成する Hono JSX（SSR）を学びました。Hono の JSX エンジンはブラウザ側でも `hono/jsx/dom` として動作し、ボタンのクリックやフォーム入力に反応する対話的な UI をそのまま構築できます。

さらに **Hono v5** では、値の変化を自動追跡して必要な DOM 箇所だけを更新するリアクティブ状態管理 `hono/jsx/signal`（Experimental）が新たに追加されました。ここでは `hono/jsx/dom` の基本、`signal`・`computed`・`effect`・`batch`・`untracked` の全 API、Hono Signals 最大の特徴である `{sig}` 直接埋め込みと `sig.value` の違い、そして従来の Hooks との位置づけを詳しく解説します。

## hono/jsx/domとSignalsが導入された背景

`hono/jsx/dom` は React に近い感覚でブラウザ上の DOM を描画・更新できる軽量ランタイムで、`render()`（新規マウント）と `hydrate()`（SSR 済み HTML へのイベント紐づけ）を提供します。

従来の Hooks（`useState` / `useEffect`）では状態が変わるたびにコンポーネント関数全体を再実行し、仮想 DOM の差分を比較する必要がありました。Hono v5 で導入された Signals は「どの値がどの計算・どの DOM ノードで使われているか」を自動でグラフ管理し、変わった箇所だけを最小コストでピンポイント更新します。

```mermaid
flowchart LR
  S["signal(0)<br/>書き換え可能な状態"] --> C["computed(() => count.value * 2)<br/>依存を自動追跡・遅延評価・キャッシュ"]
  C --> E["effect(() => ...)<br/>副作用を自動再実行"]
  S --> DOM["JSX {count}<br/>テキストノード・属性だけ直接更新"]
```

## 3つの基本プリミティブ（signal・computed・effect）詳解

### 1. signal(initialValue)

読み書き可能なリアクティブ値を作ります。`.value` を読むと「現在の計算や effect がこの Signal に依存している」ことが自動記録され、`.value = ...` で新しい値を代入すると依存先へ変更が通知されます（`Object.is` で同一値なら通知されない）。

| プロパティ / メソッド | 役割 |
|---|---|
| `sig.value` | 値の読み取り（依存を追跡）および書き込み（変更通知） |
| `sig.peek()` | 依存を追跡せずに 現在値だけを読む |
| `sig.subscribe(fn)` | 値が変化したときにコールバックを実行（解除関数を返す） |

### 2. computed(fn)

1つ以上の Signal から派生値を計算する読み取り専用の Signal です。遅延評価（Lazy）＋メモ化（キャッシュ）されるため、依存元の Signal が変わらない限り何度読んでも再計算されません。複数の `computed` が同じ元 Signal を参照する「ダイヤモンド依存」でも、不要な中間再計算が起きない設計になっています。

### 3. effect(fn)

中で参照した Signal が変化するたびに自動再実行される副作用です。`document.title` の同期、`localStorage` 保存、タイマーやイベントリスナーの登録などに使います。

- コールバック内でクリーンアップ関数を `return` すると、次回再実行の直前と購読解除時に自動で呼ばれます。
- `effect()` 自身の戻り値（`dispose` 関数）を呼ぶと監視を完全に停止できます。

```tsx
import { render } from 'hono/jsx/dom';
import { signal, computed, effect } from 'hono/jsx/signal';

const count = signal(0);
const doubled = computed(() => count.value * 2);

const dispose = effect(() => {
  document.title = `Count: ${count.value}`;
  return () => {
    // 次回実行前・dispose() 時に後始末したい処理を書く
  };
});

const Counter = () => (
  <div>
    <p>カウント：{count}（2倍：{doubled}）</p>
    <button onClick={() => count.value++}>+1</button>
    <button onClick={() => dispose()}>タイトル同期を停止</button>
  </div>
);

render(<Counter />, document.getElementById('root')!);
```

:::message
`effect()` の中で自分が読んでいる Signal へ無条件に書き込むと無限ループになります。状態の派生には必ず `computed()` を使い、`effect()` は外部世界との同期（DOM・ストレージ・通信）だけに限定してください。
:::

## {sig}直接埋め込みとsig.valueの決定的な違い

Hono JSX + Signals を使いこなすうえで最も重要なのが、JSX の中に Signal オブジェクトそのもの（`{count}`）を書くか、`.value`（`{count.value}`）を書くかの使い分けです。

```mermaid
flowchart TD
  U["count.value++ が実行される"] --> B1["JSX へ {count} を直接渡した場合"]
  U --> B2["コンポーネント内で count.value を読んだ場合"]
  B1 --> R1["コンポーネント関数は再実行されない<br/>該当のテキストノードや属性だけ直接更新"]
  B2 --> R2["コンポーネント関数全体を再実行して再描画<br/>（条件分岐・配列 map に使う）"]
```

```tsx
// テキスト表示や属性（class / disabled / value など）は {sig} を直接渡す（最速・再描画なし）
const StatusBadge = () => (
  <button disabled={isLoading}>
    件数：{count}
  </button>
);

// 一覧の .map() や条件分岐（if / 三項演算子）では .value を読んでコンポーネントを再描画する
const AlertBox = () => {
  if (!hasError.value) return null;
  return <p role="alert">{errorMessage}</p>;
};
```

「テキストや属性は `{sig}` のまま渡し、構造（DOM ツリーの形）が変わるときだけ `.value` を読む」と覚えておくと、性能と読みやすさを両立できます。

## batch()とuntracked()の使いどころ

複数の Signal を連続して書き換えるとき、そのまま書くと1行ごとに `effect` や再描画が複数回走ってしまいます。`batch(() => { ... })` で囲むと、ブロック内の変更がすべて終わった最後に1回だけ通知されます。

また `effect` やイベント処理の中で「現在値は欲しいが、この Signal の変化で再実行はさせたくない」場合は `untracked(() => sig.value)` または `sig.peek()` を使います。

```tsx
import { signal, computed, batch, untracked } from 'hono/jsx/signal';

const keyword = signal('');
const items = signal(['Hono v5', 'Signals', 'Cloudflare D1']);

const filtered = computed(() =>
  items.value.filter((item) => item.toLowerCase().includes(keyword.value.toLowerCase())),
);

const addAndClear = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed) return;
  batch(() => {
    keyword.value = '';
    items.value = [...untracked(() => items.value), trimmed];
  });
};

const FilterableList = () => (
  <section>
    <input
      value={keyword}
      placeholder="キーワードで絞り込み"
      onInput={(e) => (keyword.value = (e.target as HTMLInputElement).value)}
    />
    <button onClick={() => addAndClear('Hono JSX')}>追加</button>
    <p>表示件数：{computed(() => filtered.value.length)}</p>
    <ul>
      {filtered.value.map((item) => (
        <li>{item}</li>
      ))}
    </ul>
  </section>
);
```

## コンポーネント間・Islands間の状態共有とSSR時の注意点

Signal は React の `useState` のようにコンポーネント内部へ閉じ込める必要がなく、モジュールのトップレベル（別ファイル `stores/memo-store.ts` など）へ配置できます。複数の離れたコンポーネントや部分ハイドレーション（Islands）から同じ Signal をインポートするだけで、Context Provider の入れ子なしに状態が自動同期されます。

ただし、サーバーサイドレンダリング（SSR）で使うときは次の2点に注意します。

1. SSR 中の書き込みは無視される：Hono v5 の Signals は SSR 実行中に `.value = ...` へ書き込んでも変更を無視する設計になっています（別リクエストへ状態が漏れる事故を防ぐため）。値の書き換えは必ずブラウザ側のイベントハンドラーや `effect` 内で行います。
2. Hooks の位置づけ：Hono v5 では既存の `useState` / `useEffect` などの Hooks は互換性のため残りますが、今後の新機能開発は Signals 側へ集約される方針です。新規のクライアント UI は `hono/jsx/signal` を軸に設計するのが見通しのよい選択です。

ここまでで Hono v5 の主要機能を一通りすべて学びました。次章ではこれまでの部品を 4エンドポイントの小さなメモ API へ統合し、`@hono/cli` 1.0・`AGENTS.md`・`honojs/skills` を組み合わせた Agent-first の検証・運用ワークフローを実践します。
