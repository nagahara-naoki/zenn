export type Memo = { id: string; title: string; createdAt: string }
export type Cursor = Pick<Memo, 'id' | 'createdAt'>
export type Filter = { q: string; limit: number; after?: Cursor }

export interface MemoRepository {
  insert(memo: Memo): Promise<boolean>
  find(id: string): Promise<Memo | null>
  list(filter: Filter): Promise<Memo[]>
  rename(id: string, title: string): Promise<Memo | null | 'duplicate'>
  remove(id: string): Promise<boolean>
}

export function memoService(repo: Pick<MemoRepository, 'insert' | 'list'>) {
  return {
    async create(title: string) {
      const memo = {
        id: crypto.randomUUID(),
        title,
        createdAt: new Date().toISOString(),
      }
      return (await repo.insert(memo)) ? memo : null
    },
    async page(filter: Filter) {
      const rows = await repo.list({ ...filter, limit: filter.limit + 1 })
      const items = rows.slice(0, filter.limit)
      const last = items.at(-1)
      const next = rows.length > filter.limit && last
        ? { createdAt: last.createdAt, id: last.id }
        : null
      return { items, next }
    },
  }
}
