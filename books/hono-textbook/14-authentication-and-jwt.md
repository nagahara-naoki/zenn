---
title: "ユーザー認証とJWTの発行・検証"
---

ここまでのタスク管理 API は誰でもすべてのタスクを作成・閲覧・削除できる状態です。実務の API にするには、まず「このリクエストは誰から来たのか」を確認する認証（Authentication）が必要になります。

`users` テーブルの追加、Web Crypto API による安全なパスワードハッシュ化、そして Hono 組み込みの `hono/jwt` を使ったトークン発行と認証ミドルウェアを実装します。

## 認証の全体フロー

本書のタスク管理 API ではログイン時に署名済み JWT（JSON Web Token）を発行し、以降のリクエストでは `Authorization: Bearer <token>` ヘッダーで本人確認を行います。

```mermaid
sequenceDiagram
  participant C as Client
  participant API as Hono API
  participant MW as jwt() + currentUser MW
  participant DB as Cloudflare D1

  C->>API: POST /auth/login (email, password)
  API->>DB: email でユーザーを検索
  API->>API: Web Crypto PBKDF2 でパスワード照合
  API-->>C: 200 OK { accessToken, tokenType, expiresIn }

  C->>MW: GET /me (Authorization: Bearer <token>)
  MW->>MW: jwt({ secret, alg: 'HS256', verification }) 検証
  MW->>DB: payload.sub からユーザー取得
  MW->>API: c.set('currentUser', user) して next()
  API-->>C: 200 OK { user }
```

## usersテーブルとパスワードハッシュ化

パスワードは平文で保存せず、復元できないハッシュ値として保存します。Cloudflare Workers では Node.js 固有のネイティブ拡張（`bcrypt` など）を避け、Web 標準の **`crypto.subtle`（PBKDF2）** を使うとマルチランタイムでそのまま動きます。

まず `users` テーブルのマイグレーションを作成します。

```sql:migrations/0002_create_users.sql
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TEXT NOT NULL
);
```

ランダムなソルト（Salt）と PBKDF2 を使ったハッシュ生成・照合ユーティリティを `src/lib/password.ts` に実装します。

```ts:src/lib/password.ts
const ITERATIONS = 100_000;
const KEY_LENGTH = 32;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const fromHex = (hex: string) =>
  new Uint8Array(hex.match(/.{2}/g)?.map((b) => parseInt(b, 16)) ?? []);

const deriveKey = async (password: string, salt: Uint8Array) => {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    KEY_LENGTH * 8,
  );
  return new Uint8Array(bits);
};

export const hashPassword = async (password: string): Promise<string> => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await deriveKey(password, salt);
  return `${toHex(salt)}:${toHex(derived)}`;
};

export const verifyPassword = async (
  password: string,
  stored: string,
): Promise<boolean> => {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;

  const derived = await deriveKey(password, fromHex(saltHex));
  const expected = fromHex(hashHex);
  if (derived.length !== expected.length) return false;

  // 定数時間比較でタイミング攻撃を防ぐ
  let diff = 0;
  for (let i = 0; i < derived.length; i++) {
    diff |= derived[i]! ^ expected[i]!;
  }
  return diff === 0;
};
```

## 登録・ログインAPIとJWTの発行

ユーザー登録（`POST /auth/register`）とログイン（`POST /auth/login`）の入力スキーマを定義します。

```ts:src/schemas/auth.ts
import { z } from 'zod';

export const registerSchema = z.object({
  email: z.email().trim().toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const loginSchema = z.object({
  email: z.email().trim().toLowerCase(),
  password: z.string().min(1),
});
```

`hono/jwt` の `sign()` を使ってアクセストークンを発行します。JWT のペイロードは Base64URL エンコードされているだけで暗号化されていないため、パスワードや機密情報は入れず、最小限のクレーム（`sub`、`role`、`iss`、`aud`、`iat`、`exp`）だけを載せます。

```ts:src/routes/auth.ts
import { Hono } from 'hono';
import { sign } from 'hono/jwt';
import { AppError } from '../errors';
import { validate } from '../lib/validator';
import { createD1UserRepository } from '../repositories/d1-user-repository';
import { loginSchema, registerSchema } from '../schemas/auth';
import { createAuthService } from '../services/auth-service';
import type { AppEnv } from '../types/env';

const ACCESS_TOKEN_TTL_SECONDS = 60 * 15; // 15分

export const authRoute = new Hono<AppEnv>()
  .post('/register', validate('json', registerSchema), async (c) => {
    const input = c.req.valid('json');
    const authService = createAuthService(createD1UserRepository(c.env.DB));
    const user = await authService.register(input);
    return c.json({ user }, 201);
  })
  .post('/login', validate('json', loginSchema), async (c) => {
    const input = c.req.valid('json');
    const authService = createAuthService(createD1UserRepository(c.env.DB));
    const user = await authService.verifyLogin(input);

    if (!user) {
      // メール存在有無を推測させないため、理由は常に1種類にする
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    const now = Math.floor(Date.now() / 1000);
    const accessToken = await sign(
      {
        sub: user.id,
        role: user.role,
        iss: 'hono-task-api',
        aud: 'hono-task-client',
        iat: now,
        exp: now + ACCESS_TOKEN_TTL_SECONDS,
      },
      c.env.JWT_SECRET,
      'HS256',
    );

    return c.json({
      accessToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });
  });
```

署名に使う `JWT_SECRET` は `wrangler.jsonc` へ直書きせず、ローカル開発では `.dev.vars`（Git 管理外）、本番では `pnpm wrangler secret put JWT_SECRET` で設定します。

```text:.dev.vars
JWT_SECRET=replace-with-at-least-32-chars-random-secret
```

## JWT検証とcurrentUser注入のMiddleware

保護されたエンドポイント（`/me` や `/tasks/*`）の前段に、署名・クレーム検証を行う Middleware を置きます。Hono の `jwt()` Middleware ではアルゴリズム混同攻撃を防ぐために **`alg` の明示が必須** です。

```ts:src/middleware/auth.ts
import { createMiddleware } from 'hono/factory';
import { jwt } from 'hono/jwt';
import { AppError } from '../errors';
import { createD1UserRepository } from '../repositories/d1-user-repository';
import type { AppEnv } from '../types/env';

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const verifyJwt = jwt({
    secret: c.env.JWT_SECRET,
    alg: 'HS256',
    verification: {
      iss: 'hono-task-api',
      aud: 'hono-task-client',
    },
  });

  await verifyJwt(c, async () => {
    const payload = c.get('jwtPayload') as { sub?: unknown };
    if (typeof payload?.sub !== 'string') {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid token payload');
    }

    const userRepo = createD1UserRepository(c.env.DB);
    const user = await userRepo.findById(payload.sub);
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'User not found');
    }

    c.set('currentUser', user);
    await next();
  });
});
```

後続の Handler では `c.var.currentUser` を型安全に取り出すだけで済みます。たとえば `GET /me` は数行で書けます。

```ts:src/routes/me.ts
import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth';
import type { AppEnv } from '../types/env';

export const meRoute = new Hono<AppEnv>().get('/', requireAuth, (c) => {
  return c.json({ user: c.var.currentUser });
});
```

認証が失敗したときに `jwt()` が投げる `HTTPException(401)` も、`requireAuth` が投げる `AppError(401, 'UNAUTHORIZED', ...)` も、第8章の `errorHandler` がすべて統一 JSON 形式で返します。

次章では認証済みユーザーごとにタスクを分離し、誰が何を操作してよいかを制御する認可と API セキュリティを実装します。
