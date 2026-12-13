import type { ErrorHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'

export const onError: ErrorHandler = (err, c) => {
  if (err instanceof HTTPException) {
    if (err.status === 400) {
      return c.json({ error: { code: 'BAD_REQUEST' } }, 400)
    }
    return err.getResponse()
  }
  console.error(c.req.method, c.req.path, err.name)
  return c.json({ error: { code: 'INTERNAL_ERROR' } }, 500)
}
