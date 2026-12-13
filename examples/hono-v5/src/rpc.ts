import { hc } from 'hono/client'
import type { ClientRequestOptions, InferRequestType, InferResponseType } from 'hono/client'
import type app from './crud.ts'

export type AppType = typeof app
export function makeClient(origin: string, options?: ClientRequestOptions) {
  return hc<AppType>(origin, options)
}

type Client = ReturnType<typeof makeClient>
export type NewMemo = InferRequestType<Client['memos']['$post']>['json']
export type Created = InferResponseType<Client['memos']['$post'], 201>

export async function findTitle(client: Client, id: string) {
  const result = await client.memos[':id'].$get({ param: { id } })
  if (result.status === 404) {
    const { error } = await result.json()
    return error.code
  }
  if (result.status !== 200) throw new Error('読み込みに失敗しました')
  const memo = await result.json()
  return memo.title
}
