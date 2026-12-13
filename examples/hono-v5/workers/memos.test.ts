import { env } from 'cloudflare:workers'
import { applyD1Migrations, reset, type D1Migration } from 'cloudflare:test'
import { sign } from 'hono/jwt'
import { beforeEach, expect, it } from 'vitest'
import { memoService, type Memo } from '../src/service.ts'
import app from './app.ts'
import { d1Memos } from './repository.ts'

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

it('保存した行を別の問い合わせで読める', async () => {
  const repo = d1Memos(env.DB, 'demo')
  const memo = await memoService(repo).create('読書')
  expect(memo).not.toBeNull()
  expect(await repo.find(memo!.id)).toEqual(memo)
  expect(await memoService(repo).create('読書')).toBeNull()
})

it('作成日時が同じ3件を2件と1件に分ける', async () => {
  const repo = d1Memos(env.DB, 'demo')
  const createdAt = '2026-12-01T00:00:00.000Z'
  for (const id of ['1', '2', '3']) {
    await repo.insert({ id, title: 'メモ' + id, createdAt })
  }
  const service = memoService(repo)
  const first = await service.page({ limit: 2, q: 'メモ' })
  expect(first.items.map(m => m.id)).toEqual(['3', '2'])
  const second = await service.page({ limit: 2, q: 'メモ', after: first.next! })
  expect(second.items.map(m => m.id)).toEqual(['1'])
  expect(second.next).toBeNull()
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

it('トークンがない場合と期限切れなら401', async () => {
  expect((await app.request('/memos', {}, bindings)).status).toBe(401)
  expect((await request(await token('A', -60), '/memos')).status).toBe(401)
})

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
  expect((await request(a, '/memos', 'POST', '買い物')).status).toBe(409)

  for (const path of ['/memos', '/memos?q=買']) {
    expect(await (await request(b, path)).json()).toEqual({ items: [memoB], next: null })
  }
  const path = '/memos/' + memoA.id
  expect((await request(b, path)).status).toBe(404)
  expect((await request(b, path, 'PATCH', '変更')).status).toBe(404)
  expect((await request(b, path, 'DELETE')).status).toBe(404)
  expect(await (await request(a, path)).json()).toEqual(memoA)
  expect((await request(a, path, 'PATCH', '牛乳')).status).toBe(200)
  const updated = await request(a, path)
  expect(updated.status).toBe(200)
  expect(await updated.json()).toEqual({ ...memoA, title: '牛乳' })
  expect((await request(a, path, 'DELETE')).status).toBe(204)
  expect((await request(a, path)).status).toBe(404)
})

it('発行元、宛先、利用者、期限が条件に合わなければ401', async () => {
  const base = { iss: 'memo-auth', aud: 'memo-api', sub: 'A' }
  const exp = Math.floor(Date.now() / 1000) + 60
  for (const claims of [base, { ...base, exp, sub: '' },
    { ...base, exp, iss: 'other' }, { ...base, exp, aud: 'other' }]) {
    const jwt = await sign(claims, bindings.JWT_SECRET, 'HS256')
    expect((await request(jwt, '/memos')).status).toBe(401)
  }
})

it('重複する更新は元の値を保ち、片方だけのカーソルは拒否する', async () => {
  const a = await token('A')
  const created = await request(a, '/memos', 'POST', '牛乳')
  const { id } = await created.json() as Memo
  await request(a, '/memos', 'POST', 'パン')
  const path = '/memos/' + id
  expect((await request(a, path, 'PATCH', 'パン')).status).toBe(409)
  expect(await (await request(a, path)).json()).toMatchObject({ title: '牛乳' })
  expect((await request(a, '/memos?id=2')).status).toBe(400)
  expect((await request(a, '/memos?limit=0')).status).toBe(400)
})

it('一覧のnextを使ってHTTPで続きが読める', async () => {
  const repo = d1Memos(env.DB, 'A')
  const createdAt = '2026-12-01T00:00:00.000Z'
  for (const id of ['1', '2', '3']) {
    await repo.insert({ id, title: 'メモ' + id, createdAt })
  }
  await repo.insert({ id: '4', title: '別のタイトル', createdAt })
  const a = await token('A')
  const url = '/memos?q=メモ&limit=2'
  const first = await request(a, url)
  expect(first.status).toBe(200)
  const page = await first.json() as { items: Memo[]; next: { id: string; createdAt: string } }
  expect(page.items.map(m => m.id)).toEqual(['3', '2'])
  expect(page.next).toEqual({ id: '2', createdAt })
  const query = new URLSearchParams(page.next)
  const second = await request(a, url + '&' + query)
  expect(second.status).toBe(200)
  expect(await second.json()).toEqual({
    items: [{ id: '1', title: 'メモ1', createdAt }], next: null,
  })
})
