import { expect, it } from 'vitest'
import { createApp } from '../src/crud.ts'

function json(method: string, body: unknown) {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

it('削除したメモをもう一度読む', async () => {
  const app = createApp()
  const created = await app.request('/memos', json('POST', { title: '買い物' }))
  expect(created.status).toBe(201)
  const { id } = await created.json() as { id: string }
  const path = '/memos/' + id
  // ここに更新、読み直し、削除、再取得の検証を追加する
})
