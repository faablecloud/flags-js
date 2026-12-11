import type {
  FastifyInstance,
  FastifyRequest,
  preHandlerAsyncHookHandler,
  preHandlerHookHandler
} from 'fastify'
import fp from 'fastify-plugin'
import type { FlagKey, FlagSnapshot, Flags } from './index.js'

declare module 'fastify' {
  interface FastifyRequest {
    /** The flags of whoever makes this request. */
    readonly flags: FlagSnapshot
  }
  interface FastifyInstance {
    /** A preHandler that answers 403 unless the flag is on. */
    requireFlag(flag: FlagKey): preHandlerAsyncHookHandler
  }
}

export interface FlagsPluginOptions {
  flags: Flags
  /** Who makes the request. Default: `req.user_id`. */
  getUserId?: (req: FastifyRequest) => string | null | undefined
  /** Serves the user's flags to the frontend. */
  features?: {
    path: string
    preHandler?: preHandlerHookHandler | preHandlerHookHandler[]
  }
}

const plugin = async (app: FastifyInstance, options: FlagsPluginOptions) => {
  const { flags } = options
  const getUserId =
    options.getUserId ?? (req => (req as { user_id?: string }).user_id)
  const snapshots = new WeakMap<
    FastifyRequest,
    { id: string | null; snapshot: FlagSnapshot }
  >()

  // One snapshot for the whole request, taken on first use. Again if who it
  // is changes: something may have asked before the user was known.
  app.decorateRequest('flags', {
    getter(this: FastifyRequest) {
      const id = getUserId(this) || null
      const held = snapshots.get(this)
      if (held && held.id === id) return held.snapshot
      const snapshot = flags.forUser(id ? { id } : null)
      snapshots.set(this, { id, snapshot })
      return snapshot
    }
  })

  app.decorate('requireFlag', (flag: FlagKey): preHandlerAsyncHookHandler => {
    return async (req, reply) => {
      if (req.flags.isEnabled(flag)) return
      return reply
        .code(403)
        .header('cache-control', 'no-store')
        .send({ error: 'feature_disabled', feature: flag })
    }
  })

  if (options.features) {
    const { path, preHandler } = options.features
    app.get(path, preHandler ? { preHandler } : {}, async (req, reply) => {
      reply.header('cache-control', 'private, no-store')
      const features = req.flags.enabled()
      const tags = features
        .map(flag => [flag, req.flags.tagsOf(flag)] as const)
        .filter(([, of]) => of.length)
      return { features, tags: Object.fromEntries(tags) }
    })
  }

  app.addHook('onClose', async () => flags.close())
}

export default fp(plugin, { name: '@faable/flags', fastify: '5.x' })
