import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

const app = new Hono()
app.get('/events', (c) => streamSSE(c, async (stream) => {
  await stream.writeSSE({
    event: 'created',
    id: '1',
    data: JSON.stringify({ title: '買い物' }),
  })
}))

app.get('/memos', (c) => {
  const title = c.req.query('title') ?? '買い物'
  return c.html(
    <html lang="ja">
      <head><meta charset="utf-8" /><title>メモ</title></head>
      <body>
        <h1>メモ一覧</h1>
        <ul><li>{title}</li></ul>
      </body>
    </html>
  )
})
export default app
