import { expect, it } from 'vitest'
import { testClient } from 'hono/testing'
import { createApp } from '../src/crud.ts'

function json(method: string, body: unknown) {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

it('更新したメモを読み直し、削除後は取得できない', async () => {
  const app = createApp()
  const created = await app.request('/memos', json('POST', { title: ' 買い物 ' }))
  expect(created.status).toBe(201)
  const { id, title } = await created.json() as { id: string; title: string }
  expect(title).toBe('買い物')
  const path = '/memos/' + id
  expect(await (await app.request(path)).json()).toMatchObject({ id, title })

  const edited = await app.request(path, json('PATCH', { title: '牛乳' }))
  expect(edited.status).toBe(200)
  const after = await app.request(path)
  expect(await after.json()).toMatchObject({ id, title: '牛乳' })

  const removed = await app.request(path, { method: 'DELETE' })
  expect(removed.status).toBe(204)
  expect(await removed.text()).toBe('')
  const missing = await app.request(path)
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: { code: 'MEMO_NOT_FOUND' } })
})

it('構文と値の誤りを見分け、失敗したメモは残さない', async () => {
  const app = createApp()
  for (const title of ['  ', 123, 'あ'.repeat(101)]) {
    const bad = await app.request('/memos', json('POST', { title }))
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: { code: 'INVALID_TITLE' } })
  }
  const broken = await app.request('/memos', { ...json('POST', {}), body: '{"title":' })
  expect(broken.status).toBe(400)
  expect(await broken.json()).toEqual({ error: { code: 'BAD_REQUEST' } })
  expect(await (await app.request('/memos')).json()).toEqual({ items: [] })
})

it('testClientで作成と詳細取得をつなぐ', async () => {
  const client = testClient(createApp())
  const res = await client.memos.$post({ json: { title: '牛乳' } })
  if (res.status !== 201) throw new Error('作成に失敗')
  const { id } = await res.json()
  const found = await client.memos[':id'].$get({ param: { id } })
  expect(found.status).toBe(200)
  expect(await found.json()).toMatchObject({ id, title: '牛乳' })
})
