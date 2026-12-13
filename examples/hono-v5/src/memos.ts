import { Hono } from 'hono'
import { createFactory } from 'hono/factory'
import { validateTitle } from './validation.ts'

const factory = createFactory()
const createMemo = factory.createHandlers(validateTitle, (c) => {
  const { title } = c.req.valid('json')
  return c.json({ id: crypto.randomUUID(), title }, 201)
})

export const memos = new Hono()
  .get('/', (c) => c.json({ items: [] }))
  .get('/:id', (c) => c.json({ id: c.req.param('id') }))
  .post('/', ...createMemo)
