import { Hono } from 'hono'
import { memos } from './memos.ts'

const app = new Hono()
  .basePath('/api')
  .get('/health', (c) => c.json({ status: 'ok' }))
  .route('/memos', memos)

export type AppType = typeof app
export default app
