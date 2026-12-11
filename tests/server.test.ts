import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { type Flags, type FlagsOptions, createFlags } from '../src/index.js'

type Reply = { status?: number; body?: unknown; hang?: boolean; raw?: string }
let server: Server
let baseUrl: string
let reply: Reply
let requests: { url?: string; headers: Record<string, unknown> }[]
let dir: string
let open: Flags[]

const config = (over: object = {}) => ({
  schema: 1,
  space: 'space_1',
  environment: 'production',
  revision: 5,
  flags: { a: 'off', b: 'preview', c: 'on' },
  preview_users: ['ana'],
  ...over
})
const quiet = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })

beforeEach(async () => {
  reply = { body: config() }
  requests = []
  open = []
  dir = mkdtempSync(join(tmpdir(), 'flags-'))
  server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers })
    if (reply.hang) return
    const body = reply.raw ?? JSON.stringify(reply.body ?? {})
    const etag = `"${(reply.body as { revision?: number })?.revision}"`
    if (!reply.status && req.headers['if-none-match'] === etag) {
      res.writeHead(304).end()
      return
    }
    res.writeHead(reply.status ?? 200, { etag }).end(body)
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => {
  for (const f of open) f.close()
  server.closeAllConnections()
  server.close()
  vi.unstubAllEnvs()
})

const cacheFile = () => join(dir, 'sub', 'flags.json')
const make = (o: FlagsOptions = {}) => {
  const flags = createFlags({
    key: 'flk_test',
    baseUrl,
    cacheFile: cacheFile(),
    logger: quiet(),
    ...o
  })
  open.push(flags)
  return flags
}

test('off, preview and on, for everybody', async () => {
  const flags = make()
  await flags.ready()
  const ask = (user?: { id: string } | null) =>
    ['a', 'b', 'c', 'nope'].map(f => flags.isEnabled(f, user))
  expect(ask()).toEqual([false, false, true, false])
  expect(ask(null)).toEqual([false, false, true, false])
  expect(ask({ id: 'bob' })).toEqual([false, false, true, false])
  expect(ask({ id: 'ana' })).toEqual([false, true, true, false])
  expect(ask({ id: '' })).toEqual([false, false, true, false])
  expect(flags.forUser({ id: 'ana' }).enabled()).toEqual(['b', 'c'])
  expect(flags.forUser().enabled()).toEqual(['c'])
  expect(flags.status()).toMatchObject({ source: 'network', revision: 5 })
  expect(requests[0]!.headers.authorization).toBe('Bearer flk_test')
})

test('a state from the future is off', async () => {
  reply.body = config({ flags: { a: 'rollout', b: 'constructor' } })
  const flags = make()
  await flags.ready()
  expect(flags.forUser({ id: 'ana' }).enabled()).toEqual([])
  expect(flags.isEnabled('constructor')).toBe(false)
  expect(flags.isEnabled('__proto__')).toBe(false)
})

test('a change arrives without restarting, and is announced once', async () => {
  const flags = make({ refreshMs: 1000 })
  await flags.ready()
  const heard = vi.fn()
  flags.onChange(heard)
  const held = flags.forUser()
  reply.body = config({ revision: 6, flags: { a: 'on', c: 'off' } })
  await vi.waitFor(() => expect(flags.isEnabled('a')).toBe(true), 3000)
  expect(flags.isEnabled('c')).toBe(false)
  // Whoever already had its answers keeps them.
  expect(held.enabled()).toEqual(['c'])
  const seen = requests.length
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(seen), 3000)
  expect(requests.at(-1)!.headers['if-none-match']).toBe('"6"')
  expect(heard).toHaveBeenCalledTimes(1)
}, 10_000)

test('a listener that fails bothers nobody', async () => {
  const flags = make({ refreshMs: 1000 })
  await flags.ready()
  const heard = vi.fn()
  flags.onChange(() => {
    throw new Error('mine')
  })
  flags.onChange(heard)
  reply.body = config({ revision: 6 })
  await vi.waitFor(() => expect(heard).toHaveBeenCalled(), 3000)
})

const refreshWith = async (r: Reply) => {
  const logger = quiet()
  const flags = make({ refreshMs: 1000, logger })
  await flags.ready()
  reply = r
  const seen = requests.length
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(seen), 3000)
  await new Promise(done => setTimeout(done, 50))
  return { flags, logger }
}

test.each<[string, Reply]>([
  ['the service down', { status: 503 }],
  ['the key revoked', { status: 401 }],
  ['nonsense', { raw: '<html>' }],
  ['another schema', { body: config({ schema: 2, revision: 9 }) }],
  ['broken flags', { body: config({ revision: 9, flags: ['c'] }) }]
])('%s: keeps what it has and says so', async (_what, r) => {
  const { flags, logger } = await refreshWith(r)
  expect(flags.forUser({ id: 'ana' }).enabled()).toEqual(['b', 'c'])
  expect(flags.status().error).toBeTruthy()
  expect(flags.status().revision).toBe(5)
  expect(logger.error).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('flk_test')
})

test('an older revision is ignored', async () => {
  const { flags } = await refreshWith({
    body: config({ revision: 4, flags: { c: 'off' } })
  })
  expect(flags.isEnabled('c')).toBe(true)
  expect(flags.status()).toMatchObject({ revision: 5, error: undefined })
})

test('another space is not an older revision', async () => {
  const { flags } = await refreshWith({
    body: config({ space: 'space_2', revision: 1, flags: { z: 'on' } })
  })
  expect(flags.forUser().enabled()).toEqual(['z'])
})

test('the service down on start: the copy on disk', async () => {
  const first = make()
  await first.ready()
  first.close()
  reply = { status: 500 }
  const flags = make({ fallback: ['x'] })
  await flags.ready()
  expect(flags.status()).toMatchObject({ source: 'disk', revision: 5 })
  expect(flags.isEnabled('c')).toBe(true)
  expect(flags.isEnabled('x')).toBe(false) // the copy knows better
})

test('a broken copy is no copy', async () => {
  const first = make()
  await first.ready()
  first.close()
  expect(readdirSync(join(dir, 'sub'))).toEqual(['flags.json'])
  writeFileSync(cacheFile(), readFileSync(cacheFile(), 'utf8').slice(0, 40))
  reply = { status: 500 }
  const flags = make()
  await flags.ready()
  expect(flags.status().source).toBe('none')
})

test('nothing to read, ever: the fallback, and the rest off', async () => {
  reply = { status: 500 }
  const flags = make({ fallback: ['c'] })
  await flags.ready()
  expect(flags.status().source).toBe('fallback')
  expect(flags.forUser({ id: 'ana' }).enabled()).toEqual(['c'])
})

test('once read, the fallback counts for nothing', async () => {
  const flags = make({ fallback: ['a'] })
  await flags.ready()
  expect(flags.isEnabled('a')).toBe(false)
})

test('a service that does not answer does not hold the app', async () => {
  reply = { hang: true }
  const t0 = Date.now()
  await make({ timeoutMs: 200 }).ready()
  expect(Date.now() - t0).toBeLessThan(1000)
  const t1 = Date.now()
  await make({ timeoutMs: 60_000 }).ready()
  expect(Date.now() - t1).toBeLessThan(2500)
})

test('no key: the app starts, and asks for nothing', async () => {
  vi.stubEnv('FAABLE_FLAGS_KEY', '')
  const logger = quiet()
  const flags = make({ key: undefined, logger, fallback: ['c'] })
  await flags.ready()
  expect(flags.isEnabled('c')).toBe(true)
  expect(flags.status().error).toMatch(/FAABLE_FLAGS_KEY/)
  expect(logger.error).toHaveBeenCalledTimes(1)
  expect(requests).toEqual([])
})

test('a disk that cannot be written is not a problem', async () => {
  writeFileSync(join(dir, 'file'), '')
  const logger = quiet()
  const flags = make({ cacheFile: join(dir, 'file', 'x.json'), logger })
  await flags.ready()
  expect(flags.isEnabled('c')).toBe(true)
  expect(logger.warn).toHaveBeenCalledTimes(1)
})

test('overrides: while developing only', async () => {
  const flags = make({ overrides: { a: true, c: false, z: true } })
  await flags.ready()
  expect(flags.forUser().enabled()).toEqual(['a', 'z'])
  vi.stubEnv('NODE_ENV', 'production')
  const prod = make({ overrides: { a: true, c: false } })
  await prod.ready()
  expect(prod.forUser().enabled()).toEqual(['c'])
})

test('a broken logger does not break anything', async () => {
  const fail = () => {
    throw new Error('no')
  }
  const flags = make({ logger: { info: fail, warn: fail, error: fail } })
  await flags.ready()
  expect(flags.isEnabled('nope')).toBe(false)
  expect(flags.isEnabled('c')).toBe(true)
})

test('a misspelled flag is warned about, once', async () => {
  const logger = quiet()
  const flags = make({ logger })
  await flags.ready()
  flags.isEnabled('repotrs')
  flags.isEnabled('repotrs')
  expect(logger.warn).toHaveBeenCalledTimes(1)
})

test('closed, it asks no more', async () => {
  const flags = make({ refreshMs: 1000 })
  await flags.ready()
  flags.close()
  const seen = requests.length
  await new Promise(done => setTimeout(done, 1300))
  expect(requests.length).toBe(seen)
})

test('what is on with a tag; a service without tags, or broken ones, is no tags', async () => {
  reply.body = config({
    tags: { a: ['shop'], b: ['shop', 'beta'], c: ['shop'], d: 'shop' }
  })
  const flags = make()
  await flags.ready()
  const ana = flags.forUser({ id: 'ana' })
  expect(ana.enabled({ tag: 'shop' })).toEqual(['b', 'c'])
  expect(ana.enabled({ tag: 'beta' })).toEqual(['b'])
  expect(ana.enabled({ tag: 'nope' })).toEqual([])
  expect(ana.enabled()).toEqual(['b', 'c'])
  expect(flags.forUser().enabled({ tag: 'shop' })).toEqual(['c'])
  expect(ana.tagsOf('b')).toEqual(['shop', 'beta'])
  expect(ana.tagsOf('d')).toEqual([])

  reply.body = config({ revision: 6, tags: 'nonsense' })
  const other = make({ cacheFile: false })
  await other.ready()
  expect(other.isEnabled('c')).toBe(true)
  expect(other.forUser().enabled({ tag: 'shop' })).toEqual([])
})

test('expect: warns once of the flags that are not there', async () => {
  const logger = quiet()
  const flags = make({
    logger,
    expect: ['a', 'nope', 'neither', 'forced'],
    overrides: { forced: true }
  })
  await flags.ready()
  flags.isEnabled('nope')
  expect(logger.warn.mock.calls).toEqual([
    ['[faable flags] not in Faable Flags, so they are off: nope, neither']
  ])
})

test('expect: says nothing when they are all there, or nothing was read', async () => {
  const logger = quiet()
  await make({ logger, expect: ['a', 'b'] }).ready()
  reply = { status: 500 }
  await make({ logger, expect: ['nope'], cacheFile: false }).ready()
  expect(logger.warn).not.toHaveBeenCalled()
})
