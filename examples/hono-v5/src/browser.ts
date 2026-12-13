import { readFile } from 'node:fs/promises'
import { serve } from '@hono/node-server'
import app from './page.tsx'

app.get('/watch', async (c) => {
  const file = new URL('./watch.html', import.meta.url)
  return c.html(await readFile(file, 'utf8'))
})

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 3001 })
