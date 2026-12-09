---
title: "クライアントJSXとSignals"
---

Hono JSX はサーバーだけでなくブラウザ側でも `hono/jsx/dom` として動きます。さらに Hono v5 では値の変化を自動追跡して必要な DOM だけを更新する **Signals**（`hono/jsx/signal`、Experimental）が追加されました。`signal`・`computed`・`effect` の仕組みを小さなコードで理解します。

## Signalsの3本柱（signal・computed・effect）

Signals の世界は3つのプリミティブで構成されます。

```mermaid
flowchart LR
  S["signal(0)<br/>書き換え可能な状態"] --> C["computed(() => count.value * 2)<br/>依存を自動追跡してキャッシュ"]
  C --> E["effect(() => ...)<br/>副作用を自動再実行"]
  S --> DOM["JSX {count}<br/>該当テキスト・属性だけ更新"]
```

- `signal(initialValue)`：`.value` の読み書きで依存を追跡する状態。
- `computed(fn)`：参照している Signal が変わったときだけ再計算される派生値（遅延評価・キャッシュ付き）。
- `effect(fn)`：参照している Signal が変わるたびに再実行される副作用（ログ出力・ローカルストレージ保存・DOM 連携など）。戻り値の関数で購読を解除できる。

## 最小のカウンターで動きを掴む

`hono/jsx/dom` の `render()` と `hono/jsx/signal` を組み合わせたカウンターです。

```tsx
import { render } from 'hono/jsx/dom';
import { signal, computed, effect } from 'hono/jsx/signal';

const count = signal(0);
const doubled = computed(() => count.value * 2);

const stop = effect(() => {
  document.title = `Count: ${count.value}`;
});

const Counter = () => (
  <div>
    <p>カウント：{count}（2倍：{doubled}）</p>
    <button onClick={() => count.value++}>+1</button>
    <button onClick={() => stop()}>タイトル同期を停止</button>
  </div>
);

render(<Counter />, document.getElementById('root')!);
```

## {sig}の直接埋め込みとsig.valueの違い

Hono v5 の Signals で最も重要なポイントが、JSX に **Signal オブジェクトそのもの（`{count}`）を渡すか、`.value`（`{count.value}`）を読むか** の違いです。

```mermaid
flowchart TD
  U["count.value++ で更新"] --> B1["JSX へ {count} を直接渡した場合"]
  U --> B2["コンポーネント内で count.value を読んだ場合"]
  B1 --> R1["コンポーネント関数は再実行されず<br/>テキストノード・属性だけ直接更新"]
  B2 --> R2["そのコンポーネント全体を再描画<br/>（条件分岐や一覧 map に使う）"]
```

テキスト表示や `class`・`disabled` などの属性には `{count}` をそのまま渡すと、コンポーネント関数を再実行せず該当 DOM だけをピンポイントで更新できます。一方、値に応じて要素の出し分けや `.map()` を行いたい場合は、コンポーネント内で `items.value` を読んで再描画を走らせます。

## batch・untracked・コンポーネント間共有

複数の Signal を同時に更新するときは `batch()` でまとめると、途中の不整合な状態で `effect` が複数回走るのを防げます。依存関係を追跡せずに現在値だけ読みたいときは `untracked()` や `sig.peek()` を使います。

```tsx
import { signal, computed, batch, untracked } from 'hono/jsx/signal';

const keyword = signal('');
const items = signal(['Hono v5', 'Signals', 'Cloudflare D1']);
const filtered = computed(() =>
  items.value.filter((item) => item.toLowerCase().includes(keyword.value.toLowerCase())),
);

const resetAndAdd = (text: string) => {
  batch(() => {
    keyword.value = '';
    items.value = [...untracked(() => items.value), text];
  });
};

const FilterList = () => (
  <section>
    <input value={keyword} onInput={(e) => (keyword.value = (e.target as HTMLInputElement).value)} />
    <button onClick={() => resetAndAdd('JSX')}>追加</button>
    <ul>
      {filtered.value.map((item) => (
        <li>{item}</li>
      ))}
    </ul>
  </section>
);
```

Signal はモジュールのトップレベルに置けるため、React の Context や外部ストアを使わなくても離れたコンポーネントや Islands 間で同じ状態を共有できます。

:::message
Hono v5 の公式方針として、従来の Hooks（`useState` / `useEffect` など）は既存コードとの互換性のため維持されるものの、今後の新機能追加は Signals 側へ集約されます。なお、SSR 実行中に Signal へ書き込んでも値は無視されるため、状態の書き換えはブラウザ側のイベントハンドラーや `effect` 内で行います。
:::

ここまでで Hono v5 のすべての部品を一通り学びました。次章ではこれまでの要素を1つの小さなメモ API（4エンドポイント）へ統合し、`@hono/cli` 1.0 や `AGENTS.md` を使った Agent-first の検証ワークフローを実践します。
