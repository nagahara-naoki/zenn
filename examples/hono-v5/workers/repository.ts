import type { Memo, MemoRepository } from '../src/service.ts'

const columns = 'id, title, created_at AS createdAt'

export function d1Memos(db: D1Database, owner: string): MemoRepository {
  return {
    async insert(memo) {
      const result = await db.prepare(
        'INSERT INTO memos (id, owner_id, title, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(owner_id, title) DO NOTHING'
      ).bind(memo.id, owner, memo.title, memo.createdAt).run()
      return result.meta.changes === 1
    },

    find(id) {
      return db.prepare(
        'SELECT ' + columns + ' FROM memos WHERE owner_id = ? AND id = ?'
      ).bind(owner, id).first<Memo>()
    },

    async list({ q, limit, after }) {
      const cursor = after ? ' AND (created_at, id) < (?, ?)' : ''
      const params = after ? [after.createdAt, after.id] : []
      const result = await db.prepare(
        'SELECT ' + columns + ' FROM memos ' +
        'WHERE owner_id = ? AND instr(title, ?) > 0' + cursor +
        ' ORDER BY created_at DESC, id DESC LIMIT ?'
      ).bind(owner, q, ...params, limit).all<Memo>()
      return result.results
    },

    async rename(id, title) {
      try {
        return await db.prepare(
          'UPDATE memos SET title = ? WHERE owner_id = ? AND id = ? RETURNING ' + columns
        ).bind(title, owner, id).first<Memo>()
      } catch (err) {
        if (err instanceof Error &&
          err.message.includes('UNIQUE constraint failed: memos.owner_id, memos.title')) {
          return 'duplicate'
        }
        throw err
      }
    },

    async remove(id) {
      const result = await db.prepare(
        'DELETE FROM memos WHERE owner_id = ? AND id = ?'
      ).bind(owner, id).run()
      return result.meta.changes === 1
    },
  }
}
