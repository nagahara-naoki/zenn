import { expect, it } from 'vitest'
import app from '../src/index.ts'

it('Workersでも同じヘルスチェックを使える', async () => {
  const response = await app.fetch(new Request('https://example.test/health'))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(await response.json()).toEqual({ status: 'ok' })
})
