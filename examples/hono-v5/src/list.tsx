import { Hono } from 'hono'
import { jsxRenderer } from 'hono/jsx-renderer'

type Item = { id: string; title: string }

function MemoList({ items }: { items: Item[] }) {
  if (!items.length) return <p>まだメモがありません</p>
  return (
    <ul>
      {items.map((item) => <li key={item.id}>{item.title}</li>)}
    </ul>
  )
}

const app = new Hono()
app.use('*', jsxRenderer(({ children }) => (
  <html lang="ja">
    <head><meta charset="utf-8" /><title>メモ</title></head>
    <body><h1>メモ一覧</h1>{children}</body>
  </html>
)))
app.get('/memos', (c) => {
  const items = c.req.queries('title')?.map((title, i) => ({ id: String(i), title })) ?? []
  return c.render(<MemoList items={items} />)
})
export default app
