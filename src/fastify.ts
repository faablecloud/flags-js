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
    /**
     * The flags of whoever makes this request.
     *
     * @example
     * ```ts
     * if (req.flags.isEnabled('export')) { … }
     * ```
     */
    readonly flags: FlagSnapshot
  }
  interface FastifyInstance {
    /**
     * A preHandler that answers 403 unless the flag is on. With several, unless
     * they all are. Put it after the one that says who it is.
     *
     * @example
     * ```ts
     * app.get('/export', { preHandler: [authenticate, app.requireFlag('export')] }, handler)
     * ```
     */
    requireFlag(flag: FlagKey | readonly FlagKey[]): preHandlerAsyncHookHandler
  }
}

/** What the plugin takes. */
export interface FlagsPluginOptions {
  /** The one `createFlags` gives you. */
  flags: Flags
  /** Who makes the request. Default: `req.user_id`. */
  getUserId?: (req: FastifyRequest) => string | null | undefined
  /** Serves the user's flags to the frontend. */
  features?: {
    /** Where: what `createFlagsClient` has as `url`. */
    path: string
    /** What runs before: the one that says who it is. */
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

  app.decorate(
    'requireFlag',
    (need: FlagKey | readonly FlagKey[]): preHandlerAsyncHookHandler => {
      const needed: readonly FlagKey[] =
        typeof need === 'string' ? [need] : [...need]
      // It would let everybody in.
      if (!needed.length) throw new Error('requireFlag needs a flag')
      return async (req, reply) => {
        const off = needed.find(flag => !req.flags.isEnabled(flag))
        if (off === undefined) return
        return reply
          .code(403)
          .header('cache-control', 'no-store')
          .send({ error: 'feature_disabled', feature: off })
      }
    }
  )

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

/**
 * Faable Flags in Fastify: `req.flags`, `app.requireFlag` and, with
 * `features`, the route your frontend reads.
 *
 * @example
 * ```ts
 * import flagsPlugin from '@faable/flags/fastify'
 *
 * await app.register(flagsPlugin, {
 *   flags: createFlags({ logger: app.log }),
 *   getUserId: req => req.user_id,
 *   features: { path: '/features', preHandler: authenticate }
 * })
 * ```
 */
const flagsPlugin = fp(plugin, { name: '@faable/flags', fastify: '5.x' })

export default flagsPlugin
