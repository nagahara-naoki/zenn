import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { getSignedCookie, setSignedCookie } from 'hono/cookie'

it('空の応答とJSONのnullを区別する', async () => {
  const app = new Hono()
  app.get('/empty', (c) => c.body(null, 204))
  app.get('/value', (c) => c.json(null))
  const empty = await app.request('/empty')
  expect(empty.status).toBe(204)
  expect(await empty.text()).toBe('')
  const value = await app.request('/value')
  expect(value.status).toBe(200)
  expect(await value.text()).toBe('null')
})

it('投げた文字列をonErrorで受け取る', async () => {
  const app = new Hono()
  app.get('/', () => { throw 'missing' })
  let cause: unknown
  app.onError((err, c) => {
    cause = err.cause
    return c.text('error', 500)
  })
  expect((await app.request('/')).status).toBe(500)
  expect(cause).toBe('missing')
})

it('本文の再利用とJSONオブジェクトの参照を区別する', async () => {
  const app = new Hono().post('/', async (c) => {
    const first = await c.req.json()
    const second = await c.req.json()
    return c.json({ same: first === second, first, second })
  })
  const res = await app.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"読書"}',
  })
  expect(await res.json()).toEqual({
    same: false, first: { title: '読書' }, second: { title: '読書' },
  })
})

it('ワイルドカードがどこまで一致するかを調べる', async () => {
  const app = new Hono()
  app.get('/x*/y', (c) => c.text('suffix'))
  app.get('/wild/*/card', (c) => c.text('segment'))
  expect((await app.request('/x/y')).status).toBe(200)
  expect((await app.request('/xz/y')).status).toBe(200)
  expect((await app.request('/x/z/y')).status).toBe(404)
  expect((await app.request('/wild/a/card')).status).toBe(200)
  expect((await app.request('/wild//card')).status).toBe(404)
})

it('v4の表示設定を検証できなければ既定値を使い、v5で再設定する', async () => {
  // Hono 4.13.24のsetSignedCookieで作った表示設定。テストでのみ使う。
  const secret = 'test-only-example-for-color-preferences'
  const legacy = 'theme=green.umq%2F85nJIsCMBqaVPtegAXT%2B3S11Ophz69AKOLgFtv0%3D'
  const app = new Hono().get('/', async (c) => {
    const theme = await getSignedCookie(c, secret, 'theme')
    if (theme === false || theme === undefined) {
      await setSignedCookie(c, 'theme', 'blue', secret)
      return c.text('default')
    }
    return c.text(theme)
  })
  const read = (cookie: string) => app.request('/', { headers: { Cookie: cookie } })
  const first = await read(legacy)
  expect(await first.text()).toBe('default')
  const cookie = first.headers.get('set-cookie')!.split(';')[0]
  expect(await (await read(cookie)).text()).toBe('blue')
})
