import { expect, it } from 'vitest'
import { memoService, type Memo } from '../src/service.ts'

it('入力のタイトルを保ち、保存先が拒否したときはnullを返す', async () => {
  const saved = new Map<string, Memo>()
  const service = memoService({
    async insert(memo) {
      if (saved.has(memo.title)) return false
      saved.set(memo.title, memo)
      return true
    },
    async list() { return [...saved.values()] },
  })
  const first = await service.create('買い物')
  expect(first?.title).toBe('買い物')
  expect(await service.create('買い物')).toBeNull()
  expect([...saved.values()]).toEqual([first])
})
