import { expect, it } from 'vitest'
import app from '../src/openapi.ts'

it('仕様書に作成成功と入力エラーの両方を載せる', async () => {
  const doc = await (await app.request('/openapi.json')).json()
  for (const code of ['201', '400']) {
    expect(doc).toHaveProperty([
      'paths', '/memos', 'post', 'responses', code, 'content', 'application/json',
    ])
  }
})

it('タイトルを整え、入力エラーはコードで見分けられる', async () => {
  const send = (body: string) => app.request('/memos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  })
  const created = await send('{"title":" 買い物 "}')
  expect(created.status).toBe(201)
  expect(await created.json()).toEqual({
    title: '買い物', id: expect.any(String), createdAt: expect.any(String),
  })
  for (const [body, code] of [['{"title":" "}', 'INVALID_TITLE'], ['{', 'BAD_REQUEST']]) {
    const response = await send(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: { code } })
  }
})
