import { Hono } from 'hono'
import { defineHandler } from 'hono/handler'
import { z } from 'zod'
import { memoInput } from './validation.ts'

const output = memoInput.extend({ id: z.string().min(1) })
export const createMemo = defineHandler({
  json: memoInput,
  response: output,
})((c, { json }) => {
  c.status(201)
  return { id: crypto.randomUUID(), title: json.title }
})

const load = defineHandler(() => [{ title: '買い物' }])
export default new Hono()
  .post('/memos', createMemo)
  .get('/memos', load)
  .get('/count', load.respondWith((c, items) => c.text(String(items.length))))
