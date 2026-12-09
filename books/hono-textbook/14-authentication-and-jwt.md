---
title: "認証とJWTの実装"
---

API が公開されると、次に必要になるのが「このリクエストは誰が送ってきたのか」を判定する **認証（Authentication）** です。認証は一度設計を誤ると取り返しがつきにくいため、コードを書く前に基礎の仕組みとトレードオフを正確に押さえておくことが欠かせません。

ここでは認証と認可の違い、パスワード保存と認証方式の選択基準、JWT の構造、Hono 標準の `hono/jwt` 全主要 API（`sign()`・`verify()`・`decode()`・`jwt()` Middleware）、そしてシークレット管理とログアウト戦略までを詳しく解説します。

## 認証と認可の違い・パスワード保存の原則

まず混同しやすい2つの概念を明確に分けます。

- 認証（Authentication）：リクエスト送信者が「誰であるか」を確認すること（本人確認）。失敗時は `401 Unauthorized` を返す。
- 認可（Authorization）：確認できた本人に「その操作を行う権限があるか」を判定すること（権限確認）。失敗時は `403 Forbidden` を返す（第15章で詳説）。

### パスワードは暗号化ではなくハッシュ化する

自前で ID・パスワード認証を持つ場合、データベースへ平文パスワードを保存してはいけません。また、復号できる「暗号化（Encryption）」ではなく、元の文字列へ戻せない一方向ハッシュ（Hash）＋ユーザーごとのランダムなソルト（Salt）で保存します。

SHA-256 のような高速なハッシュ関数は総当たり攻撃に弱いため、パスワードには意図的に計算コストを高めた Argon2 や PBKDF2（Web Crypto API の `crypto.subtle.deriveBits` で利用可能）を使います。さらに実務では、自前パスワード管理のリスクを避けるために Passkey や外部 IdP（Auth0・Clerk・Cloudflare Access・OIDC）へ認証を委譲する選択肢も強く検討します。

## セッションCookie認証 vs Bearer JWT認証

Web API の認証方式は大きく「セッション Cookie 方式」と「ステートレス JWT（Bearer Token）方式」に分かれます。

| 観点 | セッション Cookie 認証 | Bearer JWT 認証 |
|---|---|---|
| 状態の保存先 | サーバー側（KV・DB・Redis） | トークン自体に署名付きで内包（ステートレス） |
| 即時無効化（強制ログアウト） | サーバーのセッション削除で即座に無効化 | 有効期限切れまで有効（失効リスト等の工夫が必要） |
| 主な相性 | 同一ドメインのブラウザアプリ | SPA・モバイルアプリ・マイクロサービス・エッジ API |
| 追加で必要な防御 | CSRF 対策（`hono/csrf`、`SameSite`） | XSS によるトークン窃取対策・短い有効期限（`exp`） |

## JWTの構造と「暗号化ではない」注意点

JWT（JSON Web Token）は `.`（ドット）で区切られた3つの Base64URL 文字列で構成されます。

```text
Header（アルゴリズム情報）.Payload（sub / role / exp 等のクレーム）.Signature（秘密鍵による署名）
```

極めて重要な原則として、JWT の Payload は署名で改ざんを防いでいるだけで、暗号化はされていません。誰でも Base64URL デコードすれば中身を読めるため、パスワード・メールアドレスの秘匿情報・クレジットカード番号などの機密データを Payload に含めてはいけません。`sub`（ユーザー ID）や `role`、発行者・期限といった最小限の識別情報だけを載せます。

```mermaid
sequenceDiagram
  participant Client
  participant Auth as POST /auth/token
  participant MW as requireAuth (hono/jwt)
  participant API as 保護された Handler

  Client->>Auth: 本人確認情報（認証済み資格情報）
  Auth-->>Client: 署名済み JWT（accessToken, expiresIn）
  Client->>MW: GET /memos (Authorization: Bearer <token>)
  MW->>MW: 署名・alg・exp・iss・aud を検証
  alt 検証 OK
    MW->>API: c.set('user', ...) を渡して next()
    API-->>Client: 200 OK
  else 検証 NG（欠落 / 期限切れ / 改ざん）
    MW-->>Client: 401 Unauthorized
  end
```

## hono/jwtの主要API詳解

Hono は Web Crypto API を用いた標準モジュール `hono/jwt` を同梱しており、追加パッケージなしで Cloudflare Workers でも Node.js でもそのまま動きます。

| API | 役割 | 注意点 |
|---|---|---|
| `sign(payload, secret, alg)` | Payload に署名して JWT 文字列を生成 | `alg`（例：`'HS256'`）と短い `exp` を明示する |
| `verify(token, secret, alg)` | 署名と有効期限を検証して Payload を返す | 失敗時は例外を送出。単体テストや手動検証で使う |
| `decode(token)` | 署名を検証せず Header / Payload を読む | 認証判定には絶対に使わない（デバッグや `kid` 参照のみ） |
| `jwt({ secret, alg, verification })` | `Authorization: Bearer`（または Cookie）を検証する Middleware | 成功すると `c.get('jwtPayload')` へ検証済み Payload を格納 |

### トークンの発行（sign）

`exp`（有効期限）と `iat`（発行時刻）は UNIX 秒（ミリ秒ではない）で指定します。Access Token の期限は 15 分（900 秒）程度と短く保つのが安全です。

```ts
import { Hono } from 'hono';
import { sign } from 'hono/jwt';

type AuthEnv = { Bindings: { JWT_SECRET: string } };
const app = new Hono<AuthEnv>();

app.post('/auth/token', async (c) => {
  // 実務ではここで DB のハッシュ済みパスワードや外部 IdP の検証を行う
  const now = Math.floor(Date.now() / 1000);
  const accessToken = await sign(
    {
      sub: 'user-1',
      role: 'member',
      iss: 'memo-api',
      aud: 'memo-client',
      iat: now,
      exp: now + 900,
    },
    c.env.JWT_SECRET,
    'HS256',
  );

  return c.json({ accessToken, tokenType: 'Bearer', expiresIn: 900 });
});
```

### 検証Middlewareの実装（algとverificationの明示）

`jwt()` Middleware を使うときは、アルゴリズム差し替え攻撃を防ぐために `alg` を必ず明示し、他サービス向けトークンの流用を防ぐために `verification` で `iss`（発行者）と `aud`（対象）も検証します。

```ts
// src/middleware/auth.ts
import { createMiddleware } from 'hono/factory';
import { jwt } from 'hono/jwt';
import { AppError } from '../lib/errors';

export type JwtUser = {
  sub: string;
  role: 'admin' | 'member';
};

export type AuthEnv = {
  Bindings: { JWT_SECRET: string };
  Variables: { user: JwtUser };
};

export const requireAuth = createMiddleware<AuthEnv>(async (c, next) => {
  const verifyJwt = jwt({
    secret: c.env.JWT_SECRET,
    alg: 'HS256',
    verification: {
      iss: 'memo-api',
      aud: 'memo-client',
    },
  });

  await verifyJwt(c, async () => {
    const payload = c.get('jwtPayload') as Partial<JwtUser> | undefined;
    if (!payload?.sub || (payload.role !== 'admin' && payload.role !== 'member')) {
      throw new AppError(401, 'INVALID_TOKEN', 'トークンの内容が不正です');
    }
    c.set('user', { sub: payload.sub, role: payload.role });
    await next();
  });
});
```

`requireAuth` を適用したルートでは、後続の Handler から `c.var.user.sub` と `c.var.user.role` を型安全に参照できます。トークン欠落・署名不正・期限切れのときは `jwt()` が `HTTPException(401)` を投げるため、第8章の `app.onError()` が統一フォーマットの 401 JSON へ変換します。

:::message
ブラウザ向けアプリで JWT を `localStorage` へ保存すると XSS 発生時にトークンを盗まれやすくなります。ブラウザクライアントでは `HttpOnly` + `Secure` + `SameSite` 属性付きの Cookie へ載せ、`jwt({ secret, alg: 'HS256', cookie: 'access_token' })` で検証する構成も有力です（その場合は第15章の CSRF 対策を併用します）。
:::

## Access Token・Refresh Tokenとログアウト戦略

Access Token は短命（15分など）にし、再ログインの頻度を減らしたい場合は長命な Refresh Token を `HttpOnly` Cookie などで安全に保管して再発行エンドポイントを用意します。Refresh Token は DB や Cloudflare KV に保存して管理すれば、ログアウト時や漏洩時にサーバー側から確実に無効化できます。

## シークレット鍵の安全な管理

`JWT_SECRET` のような秘密鍵は絶対にソースコードや `wrangler.jsonc` へ直書きしてはいけません。32バイト以上の十分な長さを持つランダム文字列を生成し、環境ごとに安全に注入します。

```bash
# ローカル開発用（.dev.vars に書き、.gitignore へ追加する）
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .dev.vars

# 本番 Cloudflare Workers への登録
pnpm exec wrangler secret put JWT_SECRET
```

次章では認証済みのユーザーが「どの操作・どのデータへアクセスしてよいか」を制御する認可（Authorization）と、CORS・セキュリティヘッダー・ボディサイズ制限・CSRF 対策などの基本防御を詳しく学びます。
