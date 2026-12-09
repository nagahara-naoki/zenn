---
title: "認証とJWTの実装"
---

API が「このリクエストは誰から送られたか」を判定する仕組みが **認証（Authentication）** です。ここでは Hono 標準の `hono/jwt` を使い、トークンの発行から検証 Middleware の組み込みまでを最小構成で実装します。

## JWT認証の全体フロー

ステートレスな API ではログイン成功時にサーバーが署名付き JWT（JSON Web Token）を発行し、クライアントは以降のリクエストの `Authorization: Bearer <token>` ヘッダーへ添付します。

```mermaid
sequenceDiagram
  participant Client
  participant Auth as POST /auth/token
  participant MW as jwt Middleware
  participant API as 保護された Handler

  Client->>Auth: ID / パスワードを送信
  Auth-->>Client: 署名済み JWT を返却
  Client->>MW: GET /memos (Authorization: Bearer ...)
  MW->>MW: 署名・alg・exp・iss/aud を検証
  alt 検証 OK
    MW->>API: c.get('jwtPayload') を渡して続行
    API-->>Client: 200 OK
  else 検証 NG
    MW-->>Client: 401 Unauthorized
  end
```

## トークンの発行（sign）

JWT の発行には `hono/jwt` の `sign()` を使います。ペイロードには主体（`sub`）、発行者（`iss`）、対象（`aud`）、有効期限（`exp`）を入れ、秘密鍵（`JWT_SECRET`）はコードへ直書きせず環境変数や Workers の Secret から読み込みます。

```ts
import { Hono } from 'hono';
import { sign } from 'hono/jwt';

type AuthEnv = { Bindings: { JWT_SECRET: string } };
const app = new Hono<AuthEnv>();

app.post('/auth/token', async (c) => {
  // 実務では DB のハッシュ済みパスワード（PBKDF2 / Argon2）や外部 IdP で本人確認を行う
  const now = Math.floor(Date.now() / 1000);
  const token = await sign(
    { sub: 'user-1', role: 'member', iss: 'memo-api', aud: 'memo-client', iat: now, exp: now + 900 },
    c.env.JWT_SECRET,
    'HS256',
  );

  return c.json({ accessToken: token, expiresIn: 900 });
});
```

有効期限（`exp`）は 15 分（900 秒）程度と短く設定します。JWT のペイロードは Base64URL エンコードされているだけで暗号化されていないため、パスワードや個人情報は絶対に含めないでください。

:::message
パスワードを自前で保存する場合は平文で保存せず、Web Crypto API の `PBKDF2` や `Argon2` などでソルト付きハッシュ化して検証します。実務では Passkey や OIDC（Auth0・Clerk・Cloudflare Access など）へ認証を委譲する選択肢も有力です。
:::

## 検証Middlewareの適用（algとverificationの明示）

保護したいルートには `hono/jwt` の `jwt()` Middleware を適用します。`alg` を必ず明示指定することでアルゴリズム差し替え攻撃を防ぎ、`verification` オプションで `iss` や `aud` の一致もあわせて検証します。

```ts
import { jwt } from 'hono/jwt';
import { createMiddleware } from 'hono/factory';

export type JwtUser = { sub: string; role: 'admin' | 'member' };
type ProtectedEnv = {
  Bindings: { JWT_SECRET: string };
  Variables: { user: JwtUser };
};

export const requireAuth = createMiddleware<ProtectedEnv>(async (c, next) => {
  const verify = jwt({
    secret: c.env.JWT_SECRET,
    alg: 'HS256',
    verification: { iss: 'memo-api', aud: 'memo-client' },
  });
  await verify(c, async () => {
    const payload = c.get('jwtPayload') as JwtUser;
    c.set('user', { sub: payload.sub, role: payload.role });
    await next();
  });
});
```

このように `requireAuth` で `c.set('user', ...)` まで済ませておくと、後続の Handler は `c.var.user.sub` だけで認証済みユーザー ID を型安全に参照できます。検証に失敗すると `jwt()` は `HTTPException(401)` を投げるため、第8章の `app.onError()` で統一フォーマットの 401 レスポンスになります。

ローカル開発時は `.dev.vars` に `JWT_SECRET=...` を書き（`.gitignore` へ追加）、本番デプロイ時は `pnpm exec wrangler secret put JWT_SECRET` で安全に登録します。

次章では認証済みのユーザーが「その操作をしてよいか」を判定する認可（Authorization）と、CORS・セキュリティヘッダーなどの基本防御を学びます。
