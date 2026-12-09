---
title: "認可とセキュリティ対策"
---

認証が「誰か」を確かめる処理なら、**認可（Authorization）** は「その人にこの操作を許すか」を判定する処理です。ここでは 401 と 403 の切り分け、所有者チェックとロール制御、さらに Hono 標準のセキュリティ Middleware を整理します。

## 401と403の使い分けと認可フロー

認証と認可は失敗時のステータスコードを明確に分けます。

- `401 Unauthorized`：トークンがない、期限切れ、署名不正など「誰か特定できない」状態。
- `403 Forbidden`：誰かは分かっているが、管理者権限がない・他人のリソースを編集しようとしたなど「許可されない」状態。

```mermaid
flowchart TD
  Req["Request"] --> A{"JWT 検証 OK?"}
  A -- "NG" --> R401["401 Unauthorized"]
  A -- "OK" --> B{"ロール または 所有者一致?"}
  B -- "NG" --> R403["403 Forbidden"]
  B -- "OK" --> OK["Handler 実行 (200 / 204)"]
```

## ロール認可と所有者チェック

ロール単位の制御は再利用できる Middleware に切り出し、個々のリソースに対する所有者チェックは Service 層（または Handler）で実施します。

```ts
import { createMiddleware } from 'hono/factory';
import { AppError } from './errors';
import type { JwtUser } from './auth';

type AuthVars = { Variables: { user: JwtUser } };

export const requireRole = (...roles: JwtUser['role'][]) =>
  createMiddleware<AuthVars>(async (c, next) => {
    if (!roles.includes(c.var.user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'この操作を実行する権限がありません');
    }
    await next();
  });

// 所有者チェックの例（管理者か作成者本人のみ削除を許可）
export const assertCanDelete = (user: JwtUser, ownerId: string) => {
  if (user.role !== 'admin' && user.sub !== ownerId) {
    throw new AppError(403, 'FORBIDDEN', '他人のメモは削除できません');
  }
};
```

URL に他人の ID を渡してアクセスを試みる攻撃（IDOR / BOLA）を防ぐため、取得・更新・削除のすべての操作で `ownerId === c.var.user.sub`（あるいは SQL の `WHERE id = ? AND owner_id = ?`）を欠かさず検証します。

## Hono標準のセキュリティMiddleware

Web API として公開するときに最低限入れておきたい防御は、Hono の組み込み Middleware で数行ずつ追加できます。

```ts
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';

const app = new Hono();

app.use('*', secureHeaders());
app.use('/api/*', cors({ origin: ['https://app.example.com'], credentials: true }));
app.use('/api/*', bodyLimit({ maxSize: 1024 * 100 })); // 100KB 上限
app.use('/api/*', csrf({ origin: 'https://app.example.com' }));
```

それぞれの役割は次のとおりです。

| Middleware | 防ぐリスクとポイント |
|---|---|
| `secureHeaders()` | `X-Content-Type-Options` や `X-Frame-Options` など主要なセキュリティヘッダーを自動付与 |
| `cors()` | 許可するフロントエンドのオリジンを明示（`credentials: true` と `origin: '*'` は併用しない） |
| `bodyLimit()` | 巨大なリクエストボディによるメモリ枯渇（DoS）を防止 |
| `csrf()` | Cookie 認証を使う際のクロスサイトリクエストフォージェリを `Origin` 検査で防止 |

さらに公開 API では Cloudflare の Rate Limiting や WAF を前段に置くと、ブルートフォース攻撃やスパイク通信からアプリを守れます。

これで第4部の実務機能が一通り揃いました。次章から第5部に入り、Hono ならではの強みである型安全な RPC クライアント（`hc`）から順に、OpenAPI・マルチランタイム・リアルタイム通信・Hono JSX & Signals までを学びます。
