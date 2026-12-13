import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'

import { onError } from './errors.ts'

const input = z.object({ title: z.string().trim().min(1).max(100) })
const memo = input.extend({ id: z.string(), createdAt: z.string() })
const invalid = z.object({ error: z.object({ code: z.string() }) })
const route = createRoute({
  method: 'post',
  path: '/memos',
  request: {
    body: { required: true, content: { 'application/json': { schema: input } } },
  },
  responses: {
    201: { description: '作成', content: { 'application/json': { schema: memo } } },
    400: { description: '入力エラー', content: { 'application/json': { schema: invalid } } },
  },
})

const app = new OpenAPIHono()
app.onError(onError)
app.openapi(route, (c) => {
  const { title } = c.req.valid('json')
  return c.json({
    id: crypto.randomUUID(), title, createdAt: new Date().toISOString(),
  }, 201)
}, (result, c) => {
  if (!result.success) return c.json({ error: { code: 'INVALID_TITLE' } }, 400)
})
app.doc('/openapi.json', {
  openapi: '3.0.3',
  info: { title: 'Memo API', version: '1.0.0' },
})

export default app
