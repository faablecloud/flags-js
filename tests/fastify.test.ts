import Fastify, { type FastifyRequest } from 'fastify'
import { expect, test } from 'vitest'
import flagsPlugin from '../src/fastify.js'
import type { Flags } from '../src/index.js'
import { createTestFlags } from '../src/testing.js'

/** `preview` is on for ana only. */
const flagsFor = (): Flags & { closed: boolean } => {
  const base = createTestFlags({ on: ['live'] })
  return {
    ...base,
    closed: false,
    forUser: user => ({
      tagsOf: () => [],
      isEnabled: f => f === 'live' || (f === 'preview' && user?.id === 'ana'),
      enabled: () => (user?.id === 'ana' ? ['live', 'preview'] : ['live'])
    }),
    close() {
      this.closed = true
    }
  }
}

const build = async () => {
  const flags = flagsFor()
  const app = Fastify()
  const auth = async (req: FastifyRequest, reply: any) => {
    const id = req.headers['x-user']
    if (!id) return reply.code(401).send({ error: 'unauthorized' })
    ;(req as { user_id?: string }).user_id = String(id)
  }
  // Somebody asks before it is known who it is.
  app.addHook('onRequest', async req => void req.flags?.isEnabled('preview'))
  await app.register(flagsPlugin, {
    flags,
    features: { path: '/features', preHandler: auth }
  })
  app.get(
    '/report',
    { preHandler: [auth, app.requireFlag('preview')] },
    async () => ({ ok: true })
  )
  app.get('/same', { preHandler: auth }, async req => ({
    same: req.flags === req.flags
  }))
  const get = (url: string, user?: string) =>
    app.inject({ url, headers: user ? { 'x-user': user } : {} })
  return { app, flags, get }
}

test('requireFlag: 401 first, then 403, then in', async () => {
  const { get } = await build()
  expect((await get('/report')).statusCode).toBe(401)
  const no = await get('/report', 'bob')
  expect(no.statusCode).toBe(403)
  expect(no.json()).toEqual({ error: 'feature_disabled', feature: 'preview' })
  expect(no.headers['cache-control']).toBe('no-store')
  expect((await get('/report', 'ana')).json()).toEqual({ ok: true })
})

test('/features gives each user their own, and nothing without one', async () => {
  const { get } = await build()
  const ana = await get('/features', 'ana')
  expect(ana.json()).toEqual({
    features: ['live', 'preview'],
    tags: {}
  })
  expect(ana.headers['cache-control']).toBe('private, no-store')
  expect((await get('/features', 'bob')).json()).toEqual({
    features: ['live'],
    tags: {}
  })
  expect((await get('/features')).statusCode).toBe(401)
})

test('one snapshot per request, and it ends with the app', async () => {
  const { app, flags, get } = await build()
  expect((await get('/same', 'ana')).json()).toEqual({ same: true })
  await app.close()
  expect(flags.closed).toBe(true)
})

test('/features carries the tags of what is on, and of nothing else', async () => {
  const app = Fastify()
  await app.register(flagsPlugin, {
    flags: createTestFlags({
      on: ['live'],
      tags: { live: ['shop'], hidden: ['plan'] }
    }),
    features: { path: '/features' }
  })
  expect((await app.inject('/features')).json()).toEqual({
    features: ['live'],
    tags: { live: ['shop'] }
  })
  await app.close()
})

test('requireFlag with several: all of them, and says which is off', async () => {
  const app = Fastify()
  const flags = createTestFlags({ on: ['a'] })
  await app.register(flagsPlugin, { flags })
  const needs = ['a', 'b'] as const
  app.get('/', { preHandler: app.requireFlag(needs) }, async () => 'in')
  const no = await app.inject('/')
  expect(no.statusCode).toBe(403)
  expect(no.json().feature).toBe('b')
  flags.set('b', true)
  expect((await app.inject('/')).body).toBe('in')
  expect(() => app.requireFlag([])).toThrow('needs a flag')
})
