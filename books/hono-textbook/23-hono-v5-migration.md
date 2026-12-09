---
title: "Hono v5の変更点とv4からの移行"
---

Hono v5.0.0 は「**Smaller**（コアのスリム化）」と「**Agent-first**（人間にもコーディングエージェントにも嘘をつかない API と開発ツール）」を掲げたメジャーリリースです。基本的なルーティング・Context・Middleware・RPC の書き心地は v4 からそのまま受け継がれていますが、曖昧だった型や同梱アダプター、非推奨 API が大きく整理されました。

v4 からの全体変化、新機能マップ、破壊的変更の Before / After、そして移行時に見落としやすい実行時の挙動変化をまとめて確認します。

## v4からv5への構造変化

Hono v5 では CommonJS ビルドの廃止、ランタイムアダプターの別パッケージ分離、公開 `.js` ファイルからの JSDoc 削除により、`hono` パッケージ本体のインストールサイズが 1.32 MB（577ファイル）から 0.71 MB（318ファイル）へと約46%削減されました。

```mermaid
flowchart LR
  subgraph V4["Hono v4 (1.32 MB)"]
    V4Core["hono 本体<br/>ESM + CommonJS<br/>全ランタイムアダプター同梱<br/>非推奨API残存"]
  end

  subgraph V5["Hono v5 (0.71 MB / -46%)"]
    V5Core["hono 本体 (ESM専用)<br/>Routing / Context / Middleware<br/>hono/handler / hono/jsx/signal"]
    V5Ad["独立アダプター群<br/>@hono/cloudflare-workers<br/>@hono/bun / @hono/deno 等"]
    V5CLI["Agent-first ツール群<br/>@hono/cli 1.0<br/>AGENTS.md / honojs/skills"]
  end

  V4 --> V5
```

## Hono v5の新機能マップ

v5 で追加された主な機能と、本書で詳しく解説している章の対応表です。

| 新機能 | 概要 | 本書の該当章 |
|---|---|---|
| `hono/handler`（Experimental） | `defineHandler()` / `defineMiddleware()` / `composeHandlers()`。プレーンオブジェクト返却や Standard Schema による入出力一括検証、`respondWith()` に対応 | 第10章 |
| `hono/jsx/signal`（Experimental） | `signal()` / `computed()` / `effect()` / `batch()` / `untracked()`。`hono/jsx/dom` でコンポーネント再描画なしのピンポイント DOM 更新を実現 | 第21章 |
| `@hono/cli` 1.0 | サーバー起動なしで `hono routes` / `request` / `batch` / `snapshot` / `diff` / `browse` を JSON 出力で実行 | 第3章・第22章 |
| Agent-first 基盤 | `create-hono` v0.20+ の `AGENTS.md` 同梱、`honojs/skills`、公式ドキュメントの `/llms.txt`・Markdown 配信 | 第2章・第22章 |

## 型チェックやビルドで気づける破壊的変更

以下の変更は移行後に `tsc --noEmit`（`strict: true` 推奨）やビルドを実行すれば機械的に検出できます。

### 1. ESM専用化（Node.js 22.12+ / tsconfig.json）

CommonJS ビルドが削除されました。Node.js では v22.12 以降（`require(esm)` 対応版）が必要です。`tsconfig.json` の `moduleResolution` は `"bundler"`、`"node16"`、`"nodenext"` のいずれかに変更します（`"node"` ではサブパス解決に失敗します）。

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "bundler"
  }
}
```

### 2. ランタイムアダプターの@hono/*パッケージ分離

`hono/<runtime>` は削除され、それぞれ独立パッケージになりました。なお、`hono/cloudflare-pages` は代替なしで削除されています（Cloudflare Workers + Static Assets へ移行します）。`hono/adapter`（`env()` / `getRuntimeKey()`）は `hono` 本体に残っています。

```ts
// Before (v4)
import { upgradeWebSocket } from 'hono/cloudflare-workers';
import { serveStatic } from 'hono/bun';

// After (v5) ※各 @hono/* パッケージのインストールが必要
import { upgradeWebSocket } from '@hono/cloudflare-workers';
import { serveStatic } from '@hono/bun';
```

### 3. c.req.json()のunknown化

```ts
// Before (v4): any だったため検証なしでも通ってしまった
const body = await c.req.json();
console.log(body.title);

// After (v5): 型引数を渡すか、Zod + zValidator + c.req.valid('json') を使う
const body = await c.req.json<{ title: string }>();
```

### 4. 引数なしc.req.query() / queries()のundefined追加

```ts
// Before (v4): string
const { name } = c.req.query();

// After (v5): string | undefined
const { name } = c.req.query();
const safeName = name ?? '';
```

### 5. JSX.IntrinsicElements属性型のSignalLike拡張

```tsx
const Link = (props: JSX.IntrinsicElements['a']) => {
  // Before (v4): props.href?.startsWith('http')
  // After (v5): string かどうかを絞り込んでから参照する
  const isExternal =
    typeof props.href === 'string' && props.href.startsWith('http');
  return <a {...props} rel={isExternal ? 'noopener' : undefined} />;
};
```

### 6. 削除された非推奨APIの移行先

| v4 で非推奨 → v5 で削除 | v5 での移行先 |
|---|---|
| `app.mount('/x', fn)` | `import { mount } from 'hono/mount'` → `app.all('/x/*', mount(fn))` |
| `app.fire()` | `import { fire } from '@hono/service-worker'` → `fire(app)` |
| `c.req.matchedRoutes` / `c.req.routePath` | `import { matchedRoutes, routePath } from 'hono/route'` → `routePath(c)` |
| `toSSG()` の `beforeRequestHook` 等の直接オプション | `plugins: [{ beforeRequestHook }, defaultPlugin()]` |
| `getColorEnabledAsync()`（`hono/utils/color`） | `getColorEnabled(c.env)`（`logger()` 自体は変更不要） |
| `bearerAuth` の `invalidTokenMessage` 等 | `invalidToken: { message: ... }` 形式へ統一 |

## 実行時挙動が変わる4つの要注意ポイント

移行で最も注意が必要なのは、コンパイルは通るのに実行時の振る舞いが変わる4つの変更です。

| 変更点 | v4 での挙動 | v5 での挙動と対処 |
|---|---|---|
| `c.json(undefined)` 等 | 空ボディのレスポンスを返す | `TypeError` をスロー（Web 標準 `Response.json()` 準拠）。空応答は `c.body(null, 204)` へ変更する |
| 非 `Error` 値の `throw` | `app.fetch()` の外へ抜ける | `Error` にラップされ（元の値は `err.cause`）`app.onError()` へ渡る。`onError` 側で `err.cause` をログに残す |
| 署名付き Cookie | 値のみに署名 | Cookie 名＋値を署名。v4 発行済みの署名付き Cookie は検証失敗（未設定扱い）になるため、再ログインや再発行フローを確認する（シークレット鍵自体は変更不要） |
| ワイルドカードの一致規則 | ルーター間で差異あり | 全ルーターで統一。`/x*/y` は `/x/y`・`/xz/y` に一致、`/x*y` は不一致、`/files/*/:name?` は非サポート |

また、`HonoRequest` のボディキャッシュが単一ソース（text または bytes）を保持して他方を生成する方式に整理され、`c.req.json()` は毎回同じオブジェクト参照を返すようになっています。

## 既存のv4アプリをv5へ上げる手順

既存の Hono v4 アプリをいきなり全面書き換えする必要はありません。次の順序で進めると安全です（なお、Hono v4 系は 2027年4月末までセキュリティ修正が提供されます）。

1. v4.13.x の段階で `@hono/*` アダプターへ先行移行します。`@hono/cloudflare-workers` や `@hono/bun` などは Hono v4.13.9 以降でも動くため、v5 へ上げる前にアダプターの import だけを済ませられます。
2. Node.js 22.12+・ESM・`moduleResolution` を整え、`hono@^5.0.0` へ更新します。
3. `tsc --noEmit`（`strict: true`）を走らせ、`c.req.json()`、`c.req.query()`、削除済み API の型エラーをすべて解消します。
4. 実行時テスト（Vitest + `hono diff`）で `c.json(undefined)`、非 `Error` throw、署名付き Cookie、ワイルドカードルートの4点を重点確認します。

次章（最終章）では本書全体で登場した API・import 元・コマンド・用語をすぐ引ける『用語集と目的別チートシート』をまとめます。
