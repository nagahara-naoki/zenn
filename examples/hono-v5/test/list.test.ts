import { expect, it } from 'vitest'
import app from '../src/list.tsx'

it('0件なら案内を返し、2件なら順番を保って文字として表示する', async () => {
  const empty = await app.request('/memos')
  expect(await empty.text()).toContain('まだメモがありません')
  const page = await app.request('/memos?title=買い物&title=%3Cb%3E')
  expect(page.headers.get('content-type')).toContain('text/html')
  expect(await page.text()).toContain('<ul><li>買い物</li><li>&lt;b&gt;</li></ul>')
})
