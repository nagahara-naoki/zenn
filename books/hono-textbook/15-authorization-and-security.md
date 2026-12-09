---
title: "認可とセキュリティ対策"
---

JWT 検証を通過しても、それだけでは「ログインしている誰か」であることしか分かりません。他人のメモの ID を URL に指定して勝手に削除できたり、一般ユーザーが管理用 API を叩けたりすれば重大な脆弱性になります。

ここでは **認可（Authorization）** の2大パターン（ロール認可と所有者チェック）、401・403・404 の判断基準、そして Hono 標準のセキュリティ Middleware（`cors`・`secureHeaders`・`bodyLimit`・`csrf`）の詳しいオプションと落とし穴を整理します。

## 401・403・404の使い分けと認可フロー

アクセス拒否時のステータスコードは、攻撃者への情報露出とクライアントの制御しやすさを考えて選びます。

| ステータス | 意味 | いつ返すか |
|---|---|---|
| `401 Unauthorized` | 未認証 | トークンなし、署名不正、有効期限切れ |
| `403 Forbidden` | 権限不足 | ログイン済みだがロール不足、または他人のリソースに対する操作 |
| `404 Not Found` | 対象が存在しない | そもそもデータがない、あるいは「存在自体を秘匿したい他人のプライベート資源」 |

```mermaid
flowchart TD
  Req["HTTP Request"] --> Auth{"JWT 検証 OK?"}
  Auth -- "NG" --> R401["401 Unauthorized"]
  Auth -- "OK" --> Role{"ロール許可?"}
  Role -- "NG" --> R403A["403 Forbidden (権限不足)"]
  Role -- "OK" --> Owner{"所有者一致 or admin?"}
  Owner -- "NG" --> R403B["403 Forbidden / 存在秘匿なら 404"]
  Owner -- "OK" --> OK["処理を実行 (200 / 204)"]
```

## ロール認可（RBAC）と所有者チェック（IDOR対策）

API の認可には「役割で制限するロール認可」と「データの持ち主を確認する所有者チェック」の2層があります。

### 1. ロール認可Middleware（requireRole）

管理者専用エンドポイントのようにパス単位で役割を制限したいときは、再利用できる Middleware として切り出します。

```ts
// src/middleware/require-role.ts
import { createMiddleware } from 'hono/factory';
import { AppError } from '../lib/errors';
import type { JwtUser } from './auth';

type RoleEnv = { Variables: { user: JwtUser } };

export const requireRole = (...allowedRoles: JwtUser['role'][]) =>
  createMiddleware<RoleEnv>(async (c, next) => {
    if (!allowedRoles.includes(c.var.user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'この操作を実行する権限がありません');
    }
    await next();
  });

// 利用例: 認証 Middleware の後に並べる
app.delete('/admin/users/:id', requireAuth, requireRole('admin'), (c) => {
  return c.body(null, 204);
});
```

### 2. 所有者チェックとIDOR（BOLA）対策

Web API の脆弱性で最も多いのが、URL の `:id` を他人の ID へ書き換えるだけでデータを読めたり消せたりしてしまう **IDOR / BOLA（オブジェクトレベルの認可漏れ）** です。

```ts
// NG: 認証済みかだけ確認して、メモの持ち主を確認していない
app.delete('/memos/:id', requireAuth, async (c) => {
  await repo.deleteById(c.req.param('id'));
  return c.body(null, 204);
});

// OK: Service 層で所有者（または管理者）であることを必ず検証する
export const assertCanAccessMemo = (user: JwtUser, ownerId: string) => {
  if (user.role !== 'admin' && user.sub !== ownerId) {
    throw new AppError(403, 'FORBIDDEN', '他人のメモにはアクセスできません');
  }
};
```

さらに強固にするには、Repository の SQL でも `WHERE id = ? AND owner_id = ?` のように所有者条件を必ず付け、一覧取得（`GET /memos`）でも `WHERE owner_id = ?` で自分のデータだけを返す二重防御にします。

## Hono標準のセキュリティMiddleware詳解

Web API をインターネットへ公開するときに必須となる防御策は、Hono の組み込み Middleware で設定できます。

### 1. CORS（hono/cors）

ブラウザ上のフロントエンドから別オリジンの API を呼ぶには CORS ヘッダーが必要です。許可するオリジン・メソッド・ヘッダーを最小限に絞ります。

```ts
import { cors } from 'hono/cors';

// NG: credentials: true と origin: '*' は仕様上併用できずセキュリティ的にも危険
app.use('/api/*', cors({ origin: '*', credentials: true }));

// OK: 許可するオリジンを環境に応じて明示する
app.use(
  '/api/*',
  cors({
    origin: ['https://app.example.com'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    exposeHeaders: ['X-Request-Id'],
    maxAge: 600,
    credentials: true,
  }),
);
```

### 2. セキュリティヘッダー（hono/secure-headers）

`secureHeaders()` を全ルートへ登録するだけで、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`、`Strict-Transport-Security` などの防御ヘッダーが一括付与されます。HTML ページを返すアプリでは `contentSecurityPolicy` オプションでスクリプトの読み込み元も制限できます。

```ts
import { secureHeaders } from 'hono/secure-headers';

app.use('*', secureHeaders());
```

### 3. リクエストボディサイズ制限（hono/body-limit）

巨大な JSON ペイロードを送りつけてメモリを枯渇させる攻撃を防ぐため、`bodyLimit()` で上限サイズを設けます。通常の JSON API であれば 50KB〜100KB 程度で十分です。

```ts
import { bodyLimit } from 'hono/body-limit';

app.use(
  '/api/*',
  bodyLimit({
    maxSize: 100 * 1024, // 100KB
    onError: (c) =>
      c.json(
        { error: { code: 'PAYLOAD_TOO_LARGE', message: 'リクエストサイズの上限を超えています' } },
        413,
      ),
  }),
);
```

### 4. CSRF保護（hono/csrf）

Cookie を使って認証情報を送る API（セッション Cookie や Cookie 保存型 JWT）では、外部サイトからの不正フォーム送信を防ぐために `hono/csrf` を適用します。`Origin` ヘッダーと `Sec-Fetch-Site` ヘッダーを検査し、許可したオリジン以外の状態変更リクエスト（`POST` / `PATCH` / `DELETE` 等）を `403` で拒否します。

```ts
import { csrf } from 'hono/csrf';

app.use('/api/*', csrf({ origin: 'https://app.example.com' }));
```

## Rate Limit・Brute Force対策とログの機密保護

ログインエンドポイント（`POST /auth/token`）や公開検索 API は、短時間の大量アクセス（ブルートフォース攻撃やスクレイピング）の標的になります。Cloudflare Workers で運用する場合は、アプリ内部のメモリカウンタではなく、エッジ前段の **Cloudflare WAF / Rate Limiting** や Workers の Rate Limiting Binding で IP・アカウント単位の回数制限を掛けるのが確実です。

またログ出力時には、`Authorization` ヘッダー、`Cookie`、パスワード、トークン文字列をそのまま `console.log()` へ流さないルールを徹底します。

## セキュリティチェックリスト

公開前に最低限確認しておきたい項目をまとめます。

- すべての保護ルートで認証（401）と認可（403 / 所有者チェック）が自動テストされているか
- `JWT_SECRET` などの秘密鍵がコードや `wrangler.jsonc` に残っていないか
- `cors()` の `origin` が本番フロントエンドのオリジンに絞られているか
- `secureHeaders()` と `bodyLimit()` が有効になっているか（Cookie 認証なら `csrf()` も）
- 500 エラー時にスタックトレースや SQL エラー詳細がレスポンスへ漏れていないか

これで第4部の実務機能（検索・認証・認可・セキュリティ）が揃いました。次章から第5部に入り、Hono ならではの強力な武器である **Hono RPC（`hono/client`）** を使った型安全なフロントエンド連携を学びます。
