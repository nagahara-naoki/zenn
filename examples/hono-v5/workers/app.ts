import { Hono } from 'hono'
import { jwt } from 'hono/jwt'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { memoService } from '../src/service.ts'
import { onError } from '../src/errors.ts'
import { validateTitle } from '../src/validation.ts'
import { d1Memos } from './repository.ts'

const listQuery = z.object({
  q: z.string().trim().max(50).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  createdAt: z.iso.datetime().optional(),
  id: z.string().min(1).optional(),
}).refine(({ createdAt, id }) => Boolean(createdAt) === Boolean(id))

const missing = { error: { code: 'MEMO_NOT_FOUND' } }
const duplicate = { error: { code: 'DUPLICATE_TITLE' } }
type Env = {
  Bindings: { DB: D1Database; JWT_SECRET: string }
  Variables: { repo: ReturnType<typeof d1Memos> }
}

const app = new Hono<Env>()
app.onError(onError)

app.use('/memos/*', (c, next) => {
  return jwt({
    secret: c.env.JWT_SECRET,
    alg: 'HS256',
    verification: { iss: 'memo-auth', aud: 'memo-api' },
  })(c, next)
})
app.use('/memos/*', async (c, next) => {
  const payload = z.object({
    sub: z.string().min(1),
    exp: z.number(),
  }).safeParse(c.get('jwtPayload'))
  if (!payload.success) {
    return c.json({ error: { code: 'INVALID_TOKEN' } }, 401)
  }
  c.set('repo', d1Memos(c.env.DB, payload.data.sub))
  await next()
})

const routes = app
  .get('/memos', zValidator('query', listQuery), async (c) => {
    const { q, limit, createdAt, id } = c.req.valid('query')
    const after = createdAt && id ? { createdAt, id } : undefined
    return c.json(await memoService(c.var.repo).page({ q, limit, after }))
  })
  .post('/memos', validateTitle, async (c) => {
    const memo = await memoService(c.var.repo).create(c.req.valid('json').title)
    if (!memo) return c.json(duplicate, 409)
    return c.json(memo, 201)
  })
  .get('/memos/:id', async (c) => {
    const memo = await c.var.repo.find(c.req.param('id'))
    if (!memo) return c.json(missing, 404)
    return c.json(memo, 200)
  })
  .patch('/memos/:id', validateTitle, async (c) => {
    const memo = await c.var.repo.rename(c.req.param('id'), c.req.valid('json').title)
    if (memo === 'duplicate') return c.json(duplicate, 409)
    if (!memo) return c.json(missing, 404)
    return c.json(memo, 200)
  })
  .delete('/memos/:id', async (c) => {
    const removed = await c.var.repo.remove(c.req.param('id'))
    if (!removed) return c.json(missing, 404)
    return c.body(null, 204)
  })

export default routes
