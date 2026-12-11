// @vitest-environment jsdom
import { act } from 'react'
import type { createClient } from '@faable/auth-js'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  Feature,
  type FlagsAuth,
  type FlagsClient,
  FlagsProvider,
  createFlagsClient
} from '../src/react.js'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

// The real client is one, or this does not compile.
const _real = (auth: ReturnType<typeof createClient>): FlagsAuth => auth

const sessionOf = (id: string) => ({
  access_token: `at_${id}`,
  id_token: `it_${id}`,
  user: { sub: id }
})
type Session = ReturnType<typeof sessionOf> | null
let session: Session
let listener: ((event: string, session: Session) => void) | undefined
let calls: { url: string; token: string | null }[]
let clients: FlagsClient[]
const unsubscribe = vi.fn()

const auth: FlagsAuth = {
  getSession: async () => {
    await null
    return { data: { session } }
  },
  onAuthStateChange: l => {
    listener = l
    return { data: { subscription: { unsubscribe } } }
  }
}
const become = (next: Session) =>
  act(async () => {
    session = next
    listener?.('SIGNED_IN', next)
  })
const doFetch = (async (url: string, init: RequestInit) => {
  const bearer = new Headers(init.headers).get('authorization')
  calls.push({ url, token: bearer && bearer.replace('Bearer ', '') })
  const who = bearer?.split('_')[1]
  return Response.json({ features: who ? ['all', who] : ['all'] })
}) as unknown as typeof fetch

const make = (
  o: { url: string } | { publicKey: string } = { url: '/features' }
) => {
  const c = createFlagsClient({ ...o, auth, fetch: doFetch })
  clients.push(c)
  return c
}

beforeEach(() => {
  session = null
  listener = undefined
  calls = []
  clients = []
  unsubscribe.mockClear()
})
afterEach(() => {
  for (const c of clients) c.close()
})

test('the session says who it is and with which token', async () => {
  const c = make()
  expect(c.getState().status).toBe('loading')
  expect(calls).toEqual([])
  await become(sessionOf('ana'))
  expect(calls).toEqual([{ url: '/features', token: 'at_ana' }])
  expect(c.enabled()).toEqual(['all', 'ana'])
  // A renewed token is the same user.
  await become({ ...sessionOf('ana'), access_token: 'at_ana2' })
  expect(calls).toHaveLength(1)
  await become(sessionOf('bob'))
  expect(c.enabled()).toEqual(['all', 'bob'])
  await become(null)
  expect(c.enabled()).toEqual([])
  expect(c.getState().status).toBe('ready')
})

test('a site without a backend sends the ID token', async () => {
  const c = make({ publicKey: 'flp_x' })
  await become(sessionOf('ana'))
  expect(calls.map(x => x.token)).toEqual([null, 'it_ana'])
  expect(c.enabled()).toEqual(['all', 'ana'])
})

test('the token of somebody else is never sent', async () => {
  make()
  await act(async () => {
    listener?.('SIGNED_IN', sessionOf('ana'))
    session = sessionOf('bob')
  })
  expect(calls).toEqual([])
})

test('closing it stops listening', async () => {
  make().close()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

test('the provider needs nothing else', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  const client = make()
  await act(async () =>
    root.render(
      <FlagsProvider client={client}>
        <Feature flag="ana" loading="wait" fallback="no">
          yes
        </Feature>
      </FlagsProvider>
    )
  )
  expect(box.textContent).toBe('wait')
  await become(sessionOf('ana'))
  expect(box.textContent).toBe('yes')
  await become(sessionOf('bob'))
  expect(box.textContent).toBe('no')
  await act(async () => root.unmount())
})

test('without `auth` and without `userId`, it says what is missing', () => {
  const client = createFlagsClient({ url: '/features', fetch: doFetch })
  clients.push(client)
  expect(() => FlagsProvider({ client })).toThrow(/userId.*auth/)
})
