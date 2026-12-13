import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'

export const memoInput = z.object({
  title: z.string().trim().min(1).max(100),
})

export const validateTitle = zValidator('json', memoInput, (result, c) => {
  if (!result.success) {
    return c.json({ error: { code: 'INVALID_TITLE' } }, 400)
  }
})
