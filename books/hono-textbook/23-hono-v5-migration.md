---
title: "Hono v5の変更点とv4からの移行"
---

Hono v5.0.0 は **Smaller**（コアのスリム化・ESM 純化）と Agent-first（人間にもコーディングエージェントにも曖昧さのない API と検証ツール）を掲げたメジャーリリースです。基本的なルーティング・Context・Middleware・Hono RPC の書き心地は v4 からそのまま受け継がれていますが、曖昧だった型・同梱アダプター・非推奨 API・一部の実行時挙動が大きく整理されました。

ここでは v4 からの全体変化、新機能マップ、コンパイル時に検出できる破壊的変更の Before / After、実行時に挙動が変わる5つの要注意ポイント、そして v4.13.x を経由した安全な段階移行手順をまとめて確認します。

## v4からv5への構造変化

Hono v5 では CommonJS ビルドの廃止、ランタイムアダプターの `@hono/*` 独立パッケージ化、公開 `.js` ファイルからの JSDoc 削除などが行われ、`hono` パッケージ本体のインストールサイズが 1.32 MB（577ファイル）から 0.71 MB（318ファイル）へと約46%削減されました。

```mermaid
flowchart LR
  subgraph V4["Hono v4 (1.32 MB / 577 files)"]
    V4Core["hono 本体<br/>ESM + CommonJS<br/>全ランタイムアダプター同梱<br/>非推奨API残存"]
  end

  subgraph V5["Hono v5 (0.71 MB / 318 files / -46%)"]
    V5Core["hono 本体 (ESM専用)<br/>Routing / Context / Middleware<br/>hono/handler / hono/jsx/signal"]
    V5Ad["独立アダプター群<br/>@hono/cloudflare-workers<br/>@hono/bun / @hono/deno 等"]
    V5CLI["Agent-first ツール群<br/>@hono/cli 1.0<br/>AGENTS.md / honojs/skills"]
  end

  V4 --> V5
```

## Hono v5の新機能マップ

v5 で追加・刷新された主な機能と、本書で詳しく解説している章の対応表です。

| 新機能 | 概要 | 参照章 |
|---|---|---|
| `hono/handler`（Experimental） | `defineHandler()` / `defineMiddleware()` / `composeHandlers()`。Standard Schema による入出力検証、`handler.respondWith()` に対応 | 第10章 |
| `hono/jsx/signal`（Experimental） | `signal()` / `computed()` / `effect()` / `batch()` / `untracked()`。`{sig}` 直接埋め込みによる再描画なし DOM 更新 | 第21章 |
| `@hono/cli` 1.0 | サーバー起動なしで `hono routes` / `request` / `batch` / `snapshot` / `diff` / `browse` を実行 | 第3章・第22章 |
| Agent-first 基盤 | `create-hono` v0.20+ の `AGENTS.md` 同梱、`honojs/skills`、公式ドキュメントの `/llms.txt`・Markdown 配信 | 第2章・第22章 |

## コンパイルや型チェックで検出できる破壊的変更

次の6項目は v5 へ更新して `tsc --noEmit`（`strict: true` 推奨）やビルドを走らせれば、コンパイラが該当箇所を機械的に教えてくれます。

### 1. ESM専用化（Node.js 22.12+ と tsconfig.json）

CommonJS ビルドが削除されました。Node.js 環境では `require(esm)` に対応した Node.js 22.12 以降が必要です。また `tsconfig.json` の `moduleResolution` は `"bundler"`・`"node16"`・`"nodenext"` のいずれかへ変更します（古い `"node"` ではサブパス解決に失敗します）。

```json
{
  "compilerOptions": {
    "module": "ESNext",
    "moduleResolution": "bundler"
  }
}
```

### 2. ランタイムアダプターの @hono/* パッケージ分離

`hono/<runtime>` のサブパスは削除され、それぞれ独立パッケージへ移されました。`hono/cloudflare-pages` は代替なしで廃止されたため、Cloudflare Workers + Static Assets へ移行します。一方、`hono/adapter`（`env()`・`getRuntimeKey()`）は引き続き `hono` 本体に残っています。

```ts
// Before (v4)
import { upgradeWebSocket } from 'hono/cloudflare-workers';
import { serveStatic } from 'hono/bun';
import { handle } from 'hono/vercel';

// After (v5) ※各 @hono/* パッケージの追加が必要
import { upgradeWebSocket } from '@hono/cloudflare-workers';
import { serveStatic } from '@hono/bun';
import { handle } from '@hono/vercel';
```

### 3. c.req.json() の unknown 化

`c.req.json()` のデフォルト戻り値型が `Promise<any>` から `Promise<unknown>` に変わりました。

```ts
// Before (v4): any だったため検証なしでも型エラーにならなかった
const body = await c.req.json();
console.log(body.title);

// After (v5): 第7章の zValidator + c.req.valid('json') を使うか、必要に応じて型引数を渡す
const body = await c.req.json<{ title: string }>();
```

### 4. 引数なし c.req.query() / c.req.queries() の undefined 追加

引数なしで呼んだときの戻り値型が `Record<string, string | undefined>` と `Record<string, string[] | undefined>` になり、キー不在時の実態と一致しました。

```ts
// Before (v4): string 扱い
const { q } = c.req.query();

// After (v5): string | undefined なのでフォールバックを明示する
const { q } = c.req.query();
const keyword = q ?? '';
```

### 5. JSX.IntrinsicElements 属性型の SignalLike 拡張

Signals を JSX 属性へ直接渡せるようになった結果、HTML 要素の属性型が `T | SignalLike<T>` になりました。

```tsx
const ExternalLink = (props: JSX.IntrinsicElements['a']) => {
  // Before (v4): props.href?.startsWith('http')
  // After (v5): string へ絞り込んでから文字列メソッドを呼ぶ
  const isExternal = typeof props.href === 'string' && props.href.startsWith('http');
  return <a {...props} rel={isExternal ? 'noopener noreferrer' : undefined} />;
};
```

### 6. 削除された非推奨 API の移行先一覧

v4 で非推奨（deprecated）とされていた API が v5 で正式に削除されました。

| v4 で削除された API | v5 での移行先 |
|---|---|
| `app.mount('/x', fn)` | `import { mount } from 'hono/mount'` → `app.all('/x/*', mount(fn))` |
| `app.fire()` | `import { fire } from '@hono/service-worker'` → `fire(app)` |
| `c.req.matchedRoutes` / `c.req.routePath` | `import { matchedRoutes, routePath } from 'hono/route'` → `routePath(c)` |
| `toSSG()` の `beforeRequestHook` 等の直接オプション | `plugins: [{ beforeRequestHook }, defaultPlugin()]` |
| `getColorEnabledAsync()`（`hono/utils/color`） | `getColorEnabled(c.env)`（`logger()` 自体は変更不要） |
| `bearerAuth` の `invalidTokenMessage` 等 | `invalidToken: { message: ... }` オブジェクト形式へ統一 |

## 実行時挙動が変わる5つの要注意ポイント

移行時に最も慎重な確認が必要なのは、TypeScript のコンパイルは通るのに実行時の挙動が変わる5項目です。

| 変更点 | v4 での挙動 | v5 での挙動と対処 |
|---|---|---|
| `c.json(undefined)` など | 空ボディのレスポンスを返す | Web 標準 `Response.json()` 準拠で `TypeError` をスロー。空応答は `c.body(null, 204)` へ置換する |
| 非 `Error` 値の `throw` | `app.fetch()` の外へ抜ける | `Error` へ自動ラップされ（元の値は `err.cause`）、`app.onError()` へ渡る。`onError` で `err.cause` をログ記録する |
| 署名付き Cookie | 値のみに署名 | Cookie 名＋値 を署名。v4 発行済みの署名付き Cookie は検証失敗（`false`）になるため再発行フローを確認する（秘密鍵は変更不要） |
| ワイルドカードの一致規則 | ルーター間で差異あり | 全ルーターで統一。`/x*/y` は `/x/y`・`/xz/y` に一致、`/x*y` は不一致、`/wild/*/card` は `/wild//card` に不一致、`/files/*/:name?` は非サポート |
| `HonoRequest` ボディキャッシュ | 形式ごとに別キャッシュ | 単一ソース（text または bytes）から他方を生成。`c.req.json()` を複数回呼ぶと同じオブジェクト参照を返す（破壊的変更に注意） |

```ts
// Before (v4): 削除 API 等でうっかり undefined を渡していた例
app.delete('/memos/:id', (c) => c.json(undefined, 204)); // v5 では実行時 TypeError!

// After (v5): 空ボディは必ず c.body(null, 204) を使う
app.delete('/memos/:id', (c) => c.body(null, 204));
```

## 既存のv4アプリを安全にv5へ移行する手順

既存の Hono v4 アプリを一気に全面書き換えする必要はありません。なお Hono v4 系は 2027年4月末までセキュリティ修正が提供されるため、次の手順で落ち着いて段階移行できます。

1. **v4.13.x の段階で `@hono/*` アダプターへ先行移行する**：`@hono/cloudflare-workers` や `@hono/bun` などの分離パッケージは Hono v4.13.9 以降でも動作するため、v5 本体へ上げる前に import の差し替えだけを安全にリリースできます。
2. 実行環境と設定を整えて `hono@^5.0.0` へ更新する：Node.js 22.12+・ESM・`tsconfig.json` の `moduleResolution` を確認します。
3. `tsc --noEmit`（`strict: true`）で型エラーを全件解消する：`c.req.json()`、`c.req.query()`、削除済み非推奨 API、JSX 属性型を修正します。
4. 実行時テストと `hono diff` で5つの挙動変更を検証する：特に `c.json(undefined)` の残存、非 `Error` throw、署名付き Cookie の再発行、ワイルドカードルートの一致テストを重点確認します。

次章（最終章）では本書全体で登場した Hono v5 の全 API・import 元・HTTP ステータスコード・コマンド・重要用語をすぐ引ける『用語集と目的別チートシート』をまとめます。
