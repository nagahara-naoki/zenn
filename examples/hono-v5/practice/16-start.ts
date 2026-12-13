import { env } from 'cloudflare:workers'
import { applyD1Migrations, reset, type D1Migration } from 'cloudflare:test'
import { sign } from 'hono/jwt'
import { beforeEach, expect, it } from 'vitest'
import type { Memo } from '../src/service.ts'
import app from '../workers/app.ts'

declare global {
  namespace Cloudflare {
    interface Env { MIGRATIONS: D1Migration[] }
  }
}

const bindings = { DB: env.DB, JWT_SECRET: crypto.randomUUID() }
beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.MIGRATIONS)
})

async function token(sub: string, seconds = 900) {
  const exp = Math.floor(Date.now() / 1000) + seconds
  return sign({ sub, exp, iss: 'memo-auth', aud: 'memo-api' }, bindings.JWT_SECRET, 'HS256')
}

function request(jwt: string, path: string, method = 'GET', title?: string) {
  return app.request(path, {
    method,
    headers: { Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
    body: title === undefined ? undefined : JSON.stringify({ title }),
  }, bindings)
}

it('AとBのメモが混ざらない', async () => {
  const a = await token('A')
  const b = await token('B')
  const createdA = await request(a, '/memos', 'POST', '買い物')
  const createdB = await request(b, '/memos', 'POST', '買い物')
  expect(createdA.status).toBe(201)
  expect(createdB.status).toBe(201)
  const memoA = await createdA.json() as Memo
  const memoB = await createdB.json() as Memo
  expect(memoA.id).not.toBe(memoB.id)

  // Bの一覧・検索結果を確認する
  // BによるAのメモの取得・更新・削除を試す
  // Aが自分のメモを読み直す
})
