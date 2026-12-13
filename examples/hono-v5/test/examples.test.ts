import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { makeClient, findTitle, type NewMemo, type Created } from '../src/rpc.ts'
import { defineHandler } from 'hono/handler'
import { z } from 'zod'
import { createApp } from '../src/crud.ts'
import requests from '../src/requests.ts'
import handler from '../src/handler.ts'
import docs from '../src/openapi.ts'
import page from '../src/page.tsx'

it('固定パスと、検索語が空の場合・ない場合を見分ける', async () => {
  expect(await (await requests.request('/memos/recent')).json()).toEqual({ kind: 'recent' })
  expect(await (await requests.request('/memos')).json()).toEqual({})
  expect(await (await requests.request('/memos?q=')).json()).toEqual({ q: '' })
  const res = await requests.request('/memos?q=hono&tag=a&tag=b')
  expect(await res.json()).toEqual({ q: 'hono', tags: ['a', 'b'] })
})

it('同じ入力を異なるハンドラーで試す', async () => {
  for (const app of [handler, docs]) {
    for (const [title, status] of [['買い物', 201], [' ', 400], [123, 400]]) {
      const res = await app.request('/memos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      })
      expect(res.status).toBe(status)
    }
  }
  expect(await (await handler.request('/count')).text()).toBe('1')
  const spec = await docs.request('/openapi.json')
  expect(await spec.json()).toHaveProperty(['paths', '/memos', 'post', 'responses', '201'])
})

it('出力が合わないときは500を返す', async () => {
  const app = new Hono().get('/', defineHandler({
    response: z.object({ id: z.string().min(1) }),
  })(() => ({ id: '' })))
  expect((await app.request('/')).status).toBe(500)
})

it('RPCの応答をステータスで絞り込む', async () => {
  const app = createApp()
  const client = makeClient('http://localhost', { fetch: app.request.bind(app) })
  const json: NewMemo = { title: '買い物' }
  const created = await client.memos.$post({ json })
  if (created.status !== 201) throw new Error('201を期待しました')
  const memo: Created = await created.json()
  expect(await findTitle(client, memo.id)).toBe('買い物')
  expect(await findTitle(client, 'missing')).toBe('MEMO_NOT_FOUND')
  const response = await client.memos[':id'].$get({ param: { id: 'missing' } })
  if (response.status !== 404) throw new Error('404を期待しました')
  expect((await response.json()).error.code).toBe('MEMO_NOT_FOUND')
})

it('HTMLは文字として表示し、SSEはイベントを1件返す', async () => {
  const html = await page.request('/memos?title=%3Cb%3E')
  expect(await html.text()).toContain('&lt;b&gt;')
  const events = await page.request('/events')
  expect(events.headers.get('content-type')).toContain('text/event-stream')
  expect(await events.text()).toContain('event: created')
})
