import { Hono } from 'hono'
import { requestId } from 'hono/request-id'

const app = new Hono()
app.get('/text', (c) => c.text('ok'))
app.get('/health', (c) => c.json({ status: 'ok' }))
app.get('/memos/recent', (c) => c.json({ kind: 'recent' }))
app.get('/memos/:id', (c) => c.json({ id: c.req.param('id') }))
app.get('/memos', (c) => {
  const { q } = c.req.query()
  const tags = c.req.queries('tag')
  return c.json({ q, tags })
})
app.use('/trace', requestId())
app.use('/trace', async (c, next) => {
  console.log('before')
  await next()
  console.log('after', c.res.status)
})
app.get('/trace', (c) => {
  console.log('handler')
  return c.json({ requestId: c.get('requestId') })
})

export default app
