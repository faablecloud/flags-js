// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { type FlagsClient, createFlagsClient } from '../src/client.js'

type Call = {
  url: string
  init: RequestInit
  reply: (body: unknown, status?: number) => Promise<void>
  fail: () => Promise<void>
}
let calls: Call[]
let clients: FlagsClient[]
let visibility: string

const tick = () => vi.advanceTimersByTimeAsync(0)
const doFetch = ((url: string, init: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    calls.push({
      url,
      init,
      reply: async (body, status = 200) => {
        resolve(new Response(JSON.stringify(body), { status }))
        await tick()
      },
      fail: async () => {
        reject(new TypeError('network'))
        await tick()
      }
    })
  })) as unknown as typeof fetch

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  clients = []
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
    () => visibility as DocumentVisibilityState
  )
})
afterEach(() => {
  for (const c of clients) c.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const backend = (o: object = {}) => {
  const c = createFlagsClient({
    url: '/features',
    getToken: async () => 'tok',
    fetch: doFetch,
    ...o
  })
  clients.push(c)
  return c
}
const site = (o: object = {}) => {
  const c = createFlagsClient({
    publicKey: 'flp_x',
    getIdToken: async () => 'idtok',
    fallback: ['fb'],
    fetch: doFetch,
    ...o
  })
  clients.push(c)
  return c
}
const see = (c: FlagsClient) => [c.getState().status, ...c.getState().features]
const auth = (call: Call) =>
  (call.init.headers as Record<string, string>)?.authorization

// ------------------------------------------------------ with a backend
test('from the session loading to the answer', async () => {
  const c = backend()
  expect(see(c)).toEqual(['loading'])
  c.setUser(undefined)
  await tick()
  expect(calls).toHaveLength(0)
  c.setUser('ana')
  await tick()
  expect(see(c)).toEqual(['loading'])
  expect(calls[0]!.url).toBe('/features')
  expect(auth(calls[0]!)).toBe('Bearer tok')
  await calls[0]!.reply({ features: ['a'] })
  expect(see(c)).toEqual(['ready', 'a'])
  expect(c.isEnabled('a')).toBe(true)
  c.setUser('ana') // again: nothing
  await tick()
  expect(calls).toHaveLength(1)
})

test('nobody logged in: ready, off, and no request', async () => {
  const c = backend()
  c.setUser(null)
  await tick()
  expect(see(c)).toEqual(['ready'])
  expect(calls).toHaveLength(0)
})

test('changing user: gone at once, and a late answer is nobody’s', async () => {
  const c = backend()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ features: ['secret'] })
  void c.refresh()
  await tick()
  c.setUser('bob')
  expect(see(c)).toEqual(['loading'])
  await calls[1]!.reply({ features: ['secret'] })
  expect(see(c)).toEqual(['loading'])
  await tick()
  await calls[2]!.reply({ features: ['b'] })
  expect(see(c)).toEqual(['ready', 'b'])
  c.setUser(null)
  expect(see(c)).toEqual(['ready'])
})

test('a token that comes late is not sent for the next user', async () => {
  let give: (t: string) => void = () => {}
  const c = backend({
    getToken: () => new Promise<string>(done => (give = done))
  })
  c.setUser('ana')
  const first = give
  c.setUser(null)
  first('ana-token')
  await tick()
  expect(calls).toHaveLength(0)
})

test('the first read fails: off, and again after 2, 5, 15, 30, 30 s', async () => {
  const c = backend()
  c.setUser('ana')
  await tick()
  await calls[0]!.fail()
  expect(see(c)).toEqual(['error'])
  let n = 1
  for (const s of [2, 5, 15, 30, 30]) {
    await vi.advanceTimersByTimeAsync(s * 1000 - 1)
    expect(calls).toHaveLength(n)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(++n)
    await calls[n - 1]!.reply({}, 500)
  }
  expect(see(c)).toEqual(['error'])
  await vi.advanceTimersByTimeAsync(30_000)
  await calls[n]!.reply({ features: ['a'] })
  expect(see(c)).toEqual(['ready', 'a'])
  await vi.advanceTimersByTimeAsync(300_000)
  expect(calls).toHaveLength(n + 1)
})

test('a later read fails: what there was stays', async () => {
  const c = backend()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ features: ['a'] })
  for (const [body, status] of [
    [{}, 500],
    [{ features: 'a' }, 200],
    [null, 200]
  ] as const) {
    void c.refresh()
    await tick()
    await calls.at(-1)!.reply(body, status)
    expect(see(c)).toEqual(['ready', 'a'])
  }
})

test('a request that hangs ends', async () => {
  const c = backend({
    fetch: ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error('abort')))
      )) as unknown as typeof fetch
  })
  c.setUser('ana')
  await vi.advanceTimersByTimeAsync(10_001)
  expect(see(c)).toEqual(['error'])
})

test('back to the tab: asks again, every 30 s at most', async () => {
  const c = backend()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ features: ['a'] })
  const back = () => document.dispatchEvent(new Event('visibilitychange'))
  back()
  await tick()
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(31_000)
  visibility = 'hidden'
  back()
  await tick()
  expect(calls).toHaveLength(1)
  visibility = 'visible'
  back()
  await tick()
  expect(calls).toHaveLength(2)
  c.close()
  await vi.advanceTimersByTimeAsync(31_000)
  back()
  await tick()
  expect(calls).toHaveLength(2)
})

test('a forgotten tab does not keep the api awake', async () => {
  const c = backend({ refreshMs: 5000 })
  c.setUser('ana')
  await tick()
  await calls[0]!.fail()
  visibility = 'hidden'
  await vi.advanceTimersByTimeAsync(600_000)
  expect(calls).toHaveLength(1)
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await tick()
  expect(calls).toHaveLength(2)
})

test('initial: no waiting, for the one the page was made for', async () => {
  const c = backend({ initial: ['a'] })
  expect(see(c)).toEqual(['ready', 'a'])
  c.setUser('ana')
  expect(see(c)).toEqual(['ready', 'a'])
  await tick()
  await calls[0]!.reply({ features: ['b'] })
  expect(see(c)).toEqual(['ready', 'b'])
  const d = backend({ initial: ['a'] })
  d.setUser('ana')
  d.setUser('bob')
  expect(see(d)).toEqual(['loading'])
  const e = backend({ initial: ['a'] })
  e.setUser(null)
  expect(see(e)).toEqual(['ready'])
})

test('without getToken it is the cookie', async () => {
  const c = backend({ getToken: undefined })
  c.setUser('ana')
  await tick()
  expect(calls[0]!.init.credentials).toBe('include')
  expect(auth(calls[0]!)).toBeUndefined()
})

test('listeners hear changes, not repetitions', async () => {
  const c = backend()
  const heard = vi.fn()
  c.subscribe(heard)
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ features: ['a'] })
  expect(heard).toHaveBeenCalledTimes(1)
  void c.refresh()
  await tick()
  await calls[1]!.reply({ features: ['a'] })
  expect(heard).toHaveBeenCalledTimes(1)
})

// --------------------------------------------------- without a backend
test('site: released at once, the rest with the user', async () => {
  const c = site()
  await tick()
  expect(calls[0]!.url).toBe('https://flags.faable.com/v1/web/flp_x/released')
  expect(auth(calls[0]!)).toBeUndefined()
  await calls[0]!.reply({ revision: 3, features: ['live'] })
  expect(see(c)).toEqual(['loading', 'live']) // session still loading
  c.setUser('ana')
  await tick()
  expect(see(c)).toEqual(['loading', 'live'])
  expect(calls[1]!.url).toBe('https://flags.faable.com/v1/web/flp_x/features')
  expect(auth(calls[1]!)).toBe('Bearer idtok')
  await calls[1]!.reply({ revision: 3, features: ['live', 'soon'] })
  expect(see(c)).toEqual(['ready', 'live', 'soon'])
  c.setUser(null)
  expect(see(c)).toEqual(['ready', 'live'])
})

test('site: the user’s part fails, the released stays', async () => {
  const c = site()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ revision: 3, features: ['live'] })
  await calls[1]!.reply({ error: 'invalid_token' }, 401)
  expect(see(c)).toEqual(['error', 'live'])
})

test('site: everything fails, the fallback', async () => {
  const c = site()
  await tick()
  expect(see(c)).toEqual(['loading'])
  c.setUser(null)
  await calls[0]!.fail()
  expect(see(c)).toEqual(['error', 'fb'])
  await vi.advanceTimersByTimeAsync(2000)
  await calls[1]!.reply({ revision: 1, features: ['live'] })
  expect(see(c)).toEqual(['ready', 'live'])
})

test('site: the newest of the two answers', async () => {
  const c = site()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ revision: 9, features: ['off-now-on'] })
  await calls[1]!.reply({ revision: 8, features: ['old'] })
  expect(see(c)).toEqual(['ready', 'off-now-on'])
  void c.refresh()
  await tick()
  await calls[2]!.reply({ revision: 7, features: ['older'] }) // behind: ignored
  await calls[3]!.reply({ revision: 10, features: ['new'] })
  expect(see(c)).toEqual(['ready', 'new'])
})

test('site without getIdToken: the released, and that is it', async () => {
  const c = site({ getIdToken: undefined })
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ revision: 1, features: ['live'] })
  expect(see(c)).toEqual(['ready', 'live'])
  expect(calls).toHaveLength(1)
})

test('what a user would see before being set', async () => {
  const c = backend()
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({ features: ['secret'] })
  const bob = c.getStateFor('bob')
  expect([bob.status, ...bob.features]).toEqual(['loading'])
  expect(c.getStateFor('bob')).toBe(bob) // the same object, for React
  expect(see(c)).toEqual(['ready', 'secret'])
})

test('tags: in the state, and to choose what is on', async () => {
  const c = backend()
  const heard = vi.fn()
  c.subscribe(heard)
  c.setUser('ana')
  await tick()
  await calls[0]!.reply({
    features: ['b', 'a', 'c'],
    tags: { a: ['shop'], b: ['shop'] }
  })
  expect(c.enabled({ tag: 'shop' })).toEqual(['a', 'b'])
  expect(c.enabled()).toEqual(['a', 'b', 'c'])
  expect(c.getState().tags.get('a')).toEqual(['shop'])
  const times = heard.mock.calls.length
  // The same features with other tags is a change.
  void c.refresh()
  await tick()
  await calls[1]!.reply({ features: ['b', 'a', 'c'], tags: { c: ['shop'] } })
  expect(heard.mock.calls.length).toBe(times + 1)
  expect(c.enabled({ tag: 'shop' })).toEqual(['c'])
  // Somebody else: nothing is left of the one before.
  c.setUser('bob')
  expect(c.enabled({ tag: 'shop' })).toEqual([])
})
