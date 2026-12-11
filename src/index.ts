import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isObject, parseTags } from './tags.js'

/**
 * Declare your flags here and a misspelled one will not compile. Do it once,
 * in a file that both your backend and your frontend import.
 *
 * @example
 * ```ts
 * export const FLAGS = ['reports', 'export'] as const
 *
 * declare module '@faable/flags' {
 *   interface Register {
 *     flags: typeof FLAGS
 *   }
 * }
 * ```
 */
// eslint-disable-next-line
export interface Register {}

/** Another way to declare them, one by one: `{ reports: true }`. */
// eslint-disable-next-line
export interface FlagRegistry {}

type Declared =
  | Extract<keyof FlagRegistry, string>
  | (Register extends { flags: readonly (infer F extends string)[] }
      ? F
      : never)

/**
 * The name of a flag: one of those declared in {@link Register}, or any string
 * when none are.
 *
 * @example
 * ```ts
 * import type { Flag } from '@faable/flags'
 *
 * type MenuItem = { label: string; flag: Flag }
 * ```
 */
export type Flag = [Declared] extends [never] ? string : Declared

/** The same as {@link Flag}. */
export type FlagKey = Flag

/** Who is asking. `id` is the one in your preview users: the `sub` in Faable Auth. */
export type User = { id: string }

/** The answers for one user, frozen: they do not change while you hold it. */
export interface FlagSnapshot {
  /** Whether the flag is on for this user. */
  isEnabled(flag: FlagKey): boolean
  /** The ones that are on; with a tag, only those that have it. */
  enabled(options?: { tag?: string }): FlagKey[]
  /** The tags of a flag, as they are in Faable Flags. */
  tagsOf(flag: FlagKey): string[]
}

/** What {@link Flags.status} says. */
export interface FlagsStatus {
  /** Where the answers come from. `none`: nowhere, everything is off. */
  source: 'network' | 'disk' | 'fallback' | 'none'
  /** Goes up with every change. */
  revision?: number
  /** The last time the service confirmed them. */
  updatedAt?: Date
  /** Why the last read failed; undefined when it did not. */
  error?: string
}

/** Reads the flags and answers whether they are on. See {@link createFlags}. */
export interface Flags {
  /** Resolves after the first read, or two seconds. Never rejects. */
  ready(): Promise<void>
  /** Without a user, a flag in preview is off. Never throws. */
  isEnabled(flag: FlagKey, user?: User | null): boolean
  /** All the answers for one user: the same ones for as long as you hold it. */
  forUser(user?: User | null): FlagSnapshot
  /** Calls `listener` when any flag changes. Returns how to stop. */
  onChange(listener: () => void): () => void
  /** Where the answers come from, for a health page. */
  status(): FlagsStatus
  /** Stops looking for changes. The Fastify plugin does it for you. */
  close(): void
}

/** What is asked of a logger: `console`, pino or Fastify's `app.log` will do. */
export interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** What {@link createFlags} takes. */
export interface FlagsOptions {
  /** The server key (`flk_…`). Defaults to FAABLE_FLAGS_KEY. */
  key?: string
  /**
   * How often to look for changes, in ms.
   * @default 30_000
   */
  refreshMs?: number
  /**
   * How long to wait for each answer, in ms.
   * @default 2_000
   */
  timeoutMs?: number
  /** Where the last answer is kept. Default `.faable/flags-<hash>.json`. */
  cacheFile?: string | false
  /**
   * On when the flags could not be read, ever: neither now nor before, on
   * disk. For what is already out for everybody.
   */
  fallback?: readonly FlagKey[]
  /**
   * The flags your code uses. Warns in the log of those that are not in
   * Faable Flags: misspelled there, or not created yet.
   */
  expect?: readonly FlagKey[]
  /** Forces flags while developing. Ignored with NODE_ENV=production. */
  overrides?: Partial<Record<FlagKey, boolean>>
  /** Where to write. Default: `console`. */
  logger?: Logger
  /** Another server than https://flags.faable.com. */
  baseUrl?: string
}

type Config = {
  space: string
  environment: string
  revision: number
  flags: Map<string, string>
  tags: Map<string, string[]>
  previewUsers: Set<string>
}

/** Null unless it is exactly what the service sends. */
const parseConfig = (raw: unknown): Config | null => {
  if (!isObject(raw) || raw.schema !== 1) return null
  const { space, environment, revision, flags, preview_users } = raw
  if (
    typeof space !== 'string' ||
    typeof environment !== 'string' ||
    !Number.isSafeInteger(revision) ||
    !isObject(flags) ||
    !Object.values(flags).every(v => typeof v === 'string') ||
    !Array.isArray(preview_users) ||
    !preview_users.every(v => typeof v === 'string')
  ) {
    return null
  }
  return {
    space,
    environment,
    revision: revision as number,
    flags: new Map(Object.entries(flags as Record<string, string>)),
    tags: parseTags(raw.tags),
    previewUsers: new Set(preview_users)
  }
}

const READY_MS = 2_000
const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err)

/**
 * Reads your flags from Faable Flags and keeps them up to date. One for the
 * whole app: what it answers comes from memory.
 *
 * In the browser, use `createFlagsClient` from `@faable/flags/client` instead.
 *
 * @example
 * ```ts
 * import { createFlags } from '@faable/flags'
 *
 * // Reads the key from FAABLE_FLAGS_KEY.
 * const flags = createFlags({ fallback: ['reports'] })
 * await flags.ready()
 *
 * if (flags.isEnabled('export', { id: userId })) {
 *   // …
 * }
 * ```
 */
export const createFlags = (options: FlagsOptions = {}): Flags => {
  const key = options.key ?? process.env.FAABLE_FLAGS_KEY ?? ''
  const refreshMs = Math.max(options.refreshMs ?? 30_000, 1_000)
  const timeoutMs = options.timeoutMs ?? 2_000
  const baseUrl = (options.baseUrl ?? 'https://flags.faable.com').replace(
    /\/+$/,
    ''
  )
  const fallback = new Set<string>(options.fallback ?? [])
  const listeners = new Set<() => void>()
  const unknown = new Set<string>()

  let config: Config | null = null
  let source: 'network' | 'disk' = 'disk'
  let updatedAt: Date | undefined
  let error: string | undefined
  let etag: string | null = null
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const closing = new AbortController()

  // A logger that breaks must not take the flags, or the app, with it.
  const log = (level: keyof Logger, text: string) => {
    try {
      ;(options.logger ?? console)[level](`[faable flags] ${text}`)
    } catch {}
  }

  const overrides = new Map<string, boolean>()
  if (options.overrides && Object.keys(options.overrides).length) {
    if (process.env.NODE_ENV === 'production') {
      log('warn', 'overrides are ignored in production')
    } else {
      for (const [flag, value] of Object.entries(options.overrides)) {
        if (typeof value === 'boolean') overrides.set(flag, value)
      }
    }
  }

  // ------------------------------------------------------------- disk
  const cacheFile =
    options.cacheFile === false || !key
      ? null
      : resolve(
          options.cacheFile ??
            `.faable/flags-${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`
        )
  let diskWorks = true

  const readDisk = () => {
    if (!cacheFile) return
    try {
      const saved = parseConfig(JSON.parse(readFileSync(cacheFile, 'utf8')))
      if (saved) config = saved
    } catch {} // none yet, or half written by somebody else: same thing
  }

  const writeDisk = (raw: unknown) => {
    if (!cacheFile || !diskWorks) return
    const tmp = `${cacheFile}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(cacheFile), { recursive: true })
      writeFileSync(tmp, JSON.stringify(raw), { mode: 0o600 })
      renameSync(tmp, cacheFile)
    } catch (err) {
      diskWorks = false
      log('warn', `no copy kept on disk: ${message(err)}`)
    }
  }

  // ---------------------------------------------------------- network
  const failed = (reason: string) => {
    if (reason !== error) log('error', `could not read the flags: ${reason}`)
    error = reason
  }

  const accept = (raw: unknown, newEtag: string | null) => {
    const next = parseConfig(raw)
    if (!next) return failed('the answer makes no sense')
    const previous = config
    const same =
      previous?.space === next.space &&
      previous.environment === next.environment
    if (same && next.revision < previous.revision) {
      // A cache on the way is behind. What we have is newer.
      return succeeded()
    }
    config = next
    etag = newEtag
    warnMissing(next)
    const changed = !same || next.revision !== previous.revision
    if (changed || source === 'disk') writeDisk(raw)
    succeeded()
    if (!changed) return
    log('info', `revision ${next.revision}`)
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (err) {
        log('error', `a change listener failed: ${message(err)}`)
      }
    }
  }

  let warned = ''
  const warnMissing = ({ flags }: Config) => {
    const missing = (options.expect ?? []).filter(
      flag => !flags.has(flag) && !overrides.has(flag)
    )
    // Said here, all at once: not again when each of them is asked for.
    for (const flag of missing) unknown.add(flag)
    const names = missing.join(', ')
    if (names && names !== warned) {
      log('warn', `not in Faable Flags, so they are off: ${names}`)
    }
    warned = names
  }

  const succeeded = () => {
    if (error !== undefined) log('info', 'reading the flags again')
    error = undefined
    source = 'network'
    updatedAt = new Date()
  }

  const read = async () => {
    try {
      const res = await fetch(`${baseUrl}/v1/config`, {
        headers: {
          authorization: `Bearer ${key}`,
          ...(etag ? { 'if-none-match': etag } : {})
        },
        redirect: 'error',
        signal: AbortSignal.any([
          closing.signal,
          AbortSignal.timeout(timeoutMs)
        ])
      })
      if (closed) return
      if (res.status === 304) return succeeded()
      if (res.status === 401) return failed('the key is not valid')
      if (!res.ok) return failed(`HTTP ${res.status}`)
      const raw: unknown = await res.json()
      if (!closed) accept(raw, res.headers.get('etag'))
    } catch (err) {
      if (!closed) failed(message(err))
    }
  }

  const schedule = () => {
    if (closed) return
    // ±10 %, so the replicas of an app do not all ask at once.
    const wait = refreshMs * (0.9 + Math.random() * 0.2)
    timer = setTimeout(() => void read().then(schedule), wait)
    timer.unref()
  }

  readDisk()
  let first: Promise<void> = Promise.resolve()
  if (key) {
    first = read()
    void first.then(schedule)
  } else {
    failed('no key: set FAABLE_FLAGS_KEY')
  }

  // ------------------------------------------------------- evaluation
  const evaluate = (
    from: Config | null,
    flag: string,
    user: string | null
  ): boolean => {
    const forced = overrides.get(flag)
    if (forced !== undefined) return forced
    if (!from) return fallback.has(flag)
    const state = from.flags.get(flag)
    if (state === undefined && !unknown.has(flag) && unknown.size < 100) {
      unknown.add(flag)
      log('warn', `there is no flag "${flag}": it is off`)
    }
    if (state === 'on') return true
    return state === 'preview' && user !== null && from.previewUsers.has(user)
  }

  const idOf = (user?: User | null): string | null =>
    typeof user?.id === 'string' && user.id ? user.id : null

  return {
    ready: () => {
      let late: ReturnType<typeof setTimeout>
      return Promise.race([
        first,
        new Promise<void>(done => {
          late = setTimeout(done, READY_MS)
        })
      ]).finally(() => clearTimeout(late))
    },
    isEnabled: (flag, user) => evaluate(config, flag, idOf(user)),
    forUser: user => {
      const from = config // replaced on a change, never modified
      const id = idOf(user)
      return {
        isEnabled: flag => evaluate(from, flag, id),
        tagsOf: flag => [...(from?.tags.get(flag) ?? [])],
        enabled: ({ tag } = {}) => {
          const all = from ? from.flags.keys() : fallback
          return [...new Set([...all, ...overrides.keys()])]
            .filter(
              flag => tag === undefined || from?.tags.get(flag)?.includes(tag)
            )
            .filter(flag => evaluate(from, flag, id))
            .sort() as FlagKey[]
        }
      }
    },
    onChange: listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    status: () => ({
      source: config ? source : fallback.size ? 'fallback' : 'none',
      revision: config?.revision,
      updatedAt,
      error
    }),
    close: () => {
      closed = true
      clearTimeout(timer)
      closing.abort()
      listeners.clear()
    }
  }
}
