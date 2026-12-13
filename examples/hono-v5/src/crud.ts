import { Hono } from 'hono'
import { onError } from './errors.ts'
import { validateTitle } from './validation.ts'

type Memo = { id: string; title: string; createdAt: string }
const missing = { error: { code: 'MEMO_NOT_FOUND' } }

export function createApp() {
  const store = new Map<string, Memo>()
  const app = new Hono()
  app.onError(onError)
  app.notFound((c) => c.json({ error: { code: 'ROUTE_NOT_FOUND' } }, 404))

  return app
    .get('/memos', (c) => c.json({ items: [...store.values()] }))
    .post('/memos', validateTitle, (c) => {
      const { title } = c.req.valid('json')
      const memo = {
        id: crypto.randomUUID(),
        title,
        createdAt: new Date().toISOString(),
      }
      store.set(memo.id, memo)
      return c.json(memo, 201)
    })
    .get('/memos/:id', (c) => {
      const memo = store.get(c.req.param('id'))
      if (!memo) return c.json(missing, 404)
      return c.json(memo, 200)
    })
    .patch('/memos/:id', validateTitle, (c) => {
      const id = c.req.param('id')
      const memo = store.get(id)
      if (!memo) return c.json(missing, 404)
      const updated = { ...memo, title: c.req.valid('json').title }
      store.set(id, updated)
      return c.json(updated, 200)
    })
    .delete('/memos/:id', (c) => {
      if (!store.delete(c.req.param('id'))) return c.json(missing, 404)
      return c.body(null, 204)
    })
}

export default createApp()
