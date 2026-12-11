import type { FlagKey } from './index.js'
import { parseTags } from './tags.js'

export {
  createFlagRules,
  type FlagAnswer,
  type FlagNeed,
  type FlagRuleMap,
  type FlagRules
} from './rules.js'

export type { Flag, FlagKey } from './index.js'

/** undefined: the session is still loading. null: nobody is logged in. */
export type UserId = string | null | undefined

/** What is known now. */
export interface FlagsState {
  /** `error`: they could not be read yet, and it keeps trying. */
  readonly status: 'loading' | 'ready' | 'error'
  /** The flags that are on. */
  readonly features: ReadonlySet<FlagKey>
  /** The tags of those features that have any. */
  readonly tags: ReadonlyMap<FlagKey, readonly string[]>
}

type Session = {
  access_token: string
  id_token?: string
  user?: { sub?: string; id?: string } | null
}

/** Who it is. Without a name for them, the token tells one from another. */
const userOf = (s: Session | null): string | null =>
  s && (s.user?.sub ?? s.user?.id ?? s.access_token)

/** What is asked of a Faable Auth client (`@faable/auth-js`). */
export interface FlagsAuth {
  getSession(): Promise<{ data: { session: Session | null } }>
  onAuthStateChange(
    listener: (event: string, session: Session | null) => void
  ): { data: { subscription: { unsubscribe(): void } } }
}

/** Reads the flags in the browser. See {@link createFlagsClient}. */
export interface FlagsClient {
  /** It knows the user by itself, from `auth`: nobody has to call setUser. */
  readonly followsSession?: boolean
  /** Says who it is. Not needed with `auth`, nor with `<FlagsProvider>`. */
  setUser(id: UserId): void
  /** Whether the flag is on. False while loading. */
  isEnabled(flag: FlagKey): boolean
  /** The ones that are on; with a tag, only those that have it. */
  enabled(options?: { tag?: string }): FlagKey[]
  /** The flags that are on, and whether they are known yet. */
  getState(): FlagsState
  /** What the state is for that user, even before setUser is called. */
  getStateFor(id: UserId): FlagsState
  /** What it was before anything was read: for server rendering. */
  getInitialStateFor(id: UserId): FlagsState
  /** Asks again now. It already does when somebody comes back to the tab. */
  refresh(): Promise<void>
  /** Calls `listener` when anything changes. Returns how to stop. */
  subscribe(listener: () => void): () => void
  /** Stops for good. */
  close(): void
}

interface CommonOptions {
  /** Your Faable Auth client: gives the user, and the token to read with. */
  auth?: FlagsAuth
  /** Known beforehand: the server already put them in the page. */
  initial?: readonly FlagKey[]
  /**
   * Also ask every so many ms, while the tab is visible.
   * @default false
   */
  refreshMs?: number | false
  /** Another `fetch`, for your tests. */
  fetch?: typeof fetch
}

/** With a backend: it decides, and this asks it what to show. */
export interface BackendOptions extends CommonOptions {
  /** The features route of your own API. */
  url: string
  /** The token for your API, without `auth`. With neither, the cookies go. */
  getToken?: () => Promise<string | null>
  publicKey?: undefined
}

/** Without a backend: hides what is off, but does not protect it. */
export interface PublicOptions extends CommonOptions {
  /** The web key (`flp_…`), for a site without a backend. */
  publicKey: string
  /** The ID token, without `auth`. With neither, only what is on for all. */
  getIdToken?: () => Promise<string | null>
  /** On when the flags could not be read. */
  fallback?: readonly FlagKey[]
  url?: undefined
  /** Another server than https://flags.faable.com. */
  baseUrl?: string
}

/** What {@link createFlagsClient} takes: `url` or `publicKey`. */
export type FlagsClientOptions = BackendOptions | PublicOptions

type Tags = ReadonlyMap<string, readonly string[]>
type Answer = { revision: number; features: ReadonlySet<string>; tags: Tags }
/** One of the things to read, and how it went. */
type Part = { answer: Answer | null; failed: boolean }

const RETRY_MS = [2_000, 5_000, 15_000, 30_000]
const FOCUS_MS = 30_000
const TIMEOUT_MS = 10_000
const NONE: ReadonlySet<string> = new Set()
const NO_TAGS: Tags = new Map()

/** Those of `state` that have the tag; all of them without one. */
export const withTag = (state: FlagsState, tag?: string): FlagKey[] =>
  [...state.features].filter(
    f => tag === undefined || state.tags.get(f)?.includes(tag)
  )

const hasPage = () =>
  typeof window !== 'undefined' && typeof document !== 'undefined'
const hidden = () => hasPage() && document.visibilityState === 'hidden'

const sameState = (a: FlagsState, b: FlagsState) =>
  a.status === b.status &&
  a.features.size === b.features.size &&
  [...a.features].every(f => b.features.has(f)) &&
  JSON.stringify([...a.tags]) === JSON.stringify([...b.tags])

const parse = (raw: unknown): Answer => {
  const { features, revision, tags } = (raw ?? {}) as Record<string, unknown>
  if (!Array.isArray(features) || !features.every(f => typeof f === 'string')) {
    throw new Error('the answer makes no sense')
  }
  return {
    revision: typeof revision === 'number' ? revision : 0,
    features: new Set(features as string[]),
    tags: parseTags(tags)
  }
}

/**
 * The flags in the browser. One for the whole app, outside your components.
 *
 * @example With a backend, that serves them with `@faable/flags/fastify`
 * ```ts
 * const flags = createFlagsClient({ url: '/features', auth })
 * ```
 *
 * @example Without a backend
 * ```ts
 * const flags = createFlagsClient({ publicKey: 'flp_…', auth })
 * ```
 *
 * `auth` is your Faable Auth client, from `@faable/auth-js`: the flags follow
 * its session by themselves.
 */
export const createFlagsClient = (options: FlagsClientOptions): FlagsClient => {
  const isPublic = options.publicKey !== undefined
  const doFetch: typeof fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const initial: ReadonlySet<string> | null = options.initial
    ? new Set(options.initial)
    : null
  const fallback: ReadonlySet<string> = new Set(
    isPublic ? (options.fallback ?? []) : []
  )
  const { auth } = options
  const getToken =
    (isPublic ? options.getIdToken : options.getToken) ??
    (auth &&
      (async () => {
        const { session } = (await auth.getSession()).data
        // It changed hands while asking: that is somebody else's token.
        if (userOf(session) !== user) return null
        return (isPublic ? session?.id_token : session?.access_token) ?? null
      }))
  // Nobody to ask for: without a token only the released ones matter.
  const asksForUser = !isPublic || getToken !== undefined
  const base = isPublic
    ? `${(options.baseUrl ?? 'https://flags.faable.com').replace(/\/+$/, '')}/v1/web/${encodeURIComponent(options.publicKey)}`
    : ''

  const empty = (): Part => ({ answer: null, failed: false })
  let user: UserId
  let known = false // somebody has been set: `initial` was for the first one
  let released = empty() // public mode: what is on for everybody
  let personal = empty() // what is on for `user`
  let closed = false
  let readAt = 0
  let attempts = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()

  // ------------------------------------------------------------ state
  const compute = (
    id: UserId,
    pub: Part,
    own: Part,
    start: ReadonlySet<string> | null
  ): FlagsState => {
    if (!isPublic) {
      if (own.answer) {
        const { features, tags } = own.answer
        return { status: 'ready', features, tags }
      }
      const tags = NO_TAGS
      // `initial` belongs to whoever the page was rendered for.
      if (start && id !== null) {
        return { status: 'ready', features: start, tags }
      }
      if (id === null) return { status: 'ready', features: NONE, tags }
      return { status: own.failed ? 'error' : 'loading', features: NONE, tags }
    }
    const answer =
      own.answer && pub.answer
        ? // The newest; on a tie, the one that knows the user.
          pub.answer.revision > own.answer.revision
          ? pub.answer
          : own.answer
        : (own.answer ?? (start && id !== null ? null : pub.answer))
    const features =
      answer?.features ??
      (start && id !== null ? start : pub.failed ? fallback : (start ?? NONE))
    const needsUser = asksForUser && id !== null
    const part = needsUser ? own : pub
    const status = part.answer
      ? 'ready'
      : start && id !== null
        ? 'ready'
        : id !== undefined && part.failed
          ? 'error'
          : 'loading'
    return { status, features, tags: answer?.tags ?? NO_TAGS }
  }

  /** The state if `id` were the user, from what is known now. */
  const stateOf = (id: UserId): FlagsState => {
    const own = id === user ? personal : empty()
    return compute(id, released, own, !known || id === user ? start : null)
  }
  let start = initial

  let state = compute(undefined, released, personal, start)
  let guess: { id: UserId; of: FlagsState; state: FlagsState } | null = null
  // Three at most: on a server the client outlives many users.
  const pristine = new Map<string, FlagsState>()

  const update = () => {
    const next = stateOf(user)
    if (sameState(state, next)) return
    state = next
    for (const listener of [...listeners]) listener()
  }

  // ---------------------------------------------------------- reading
  const get = async (url: string, init: RequestInit): Promise<Answer> => {
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS)
    try {
      const res = await doFetch(url, { ...init, signal: abort.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parse(await res.json())
    } finally {
      clearTimeout(timeout)
    }
  }

  let releasedSeq = 0
  const readReleased = async () => {
    const seq = ++releasedSeq
    let answer: Answer | null = null
    try {
      answer = await get(`${base}/released`, { credentials: 'omit' })
    } catch {}
    if (closed || seq !== releasedSeq) return
    const older =
      answer && released.answer && answer.revision < released.answer.revision
    if (answer && !older) released = { answer, failed: false }
    if (!answer) released = { ...released, failed: true }
    update()
  }

  let personalSeq = 0
  const readPersonal = async () => {
    const seq = ++personalSeq
    let answer: Answer | null = null
    try {
      const token = getToken ? await getToken() : null
      if (getToken && !token) throw new Error('no token')
      // The user may have changed while the token came: not sent then.
      if (closed || seq !== personalSeq) return
      answer = await get(isPublic ? `${base}/features` : options.url, {
        cache: 'no-store',
        credentials: isPublic ? 'omit' : getToken ? 'same-origin' : 'include',
        headers: token ? { authorization: `Bearer ${token}` } : {}
      })
    } catch {}
    // Late: somebody else is the user now, or something newer was asked.
    if (closed || seq !== personalSeq) return
    personal = answer
      ? { answer, failed: false }
      : { ...personal, failed: true }
    if (answer) start = null
    update()
  }

  const read = async (what: { released: boolean; personal: boolean }) => {
    if (closed) return
    clearTimeout(retry)
    retry = undefined
    readAt = Date.now()
    await Promise.all([
      what.released && isPublic ? readReleased() : null,
      what.personal && asksForUser && typeof user === 'string'
        ? readPersonal()
        : null
    ])
    if (closed || retry) return
    // Once read it is kept, and the next read is the next refresh. Never
    // read, it is tried again. Not from a hidden tab: coming back does it.
    const missing =
      (isPublic && released.failed && !released.answer) ||
      (typeof user === 'string' && personal.failed && !personal.answer)
    if (!missing) {
      attempts = 0
      return
    }
    const wait = RETRY_MS[Math.min(attempts++, RETRY_MS.length - 1)]
    retry = setTimeout(() => {
      retry = undefined
      if (!hidden()) void refresh()
    }, wait)
  }

  const refresh = () => read({ released: true, personal: true })

  // ------------------------------------------------------------- page
  const onReturn = () => {
    if (hidden()) return
    // A retry that came due while hidden is still owed.
    const owed = attempts > 0 && !retry
    if (!owed && Date.now() - readAt < FOCUS_MS) return
    if (isPublic || typeof user === 'string') void refresh()
  }
  let every: ReturnType<typeof setInterval> | undefined
  if (hasPage()) {
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('online', onReturn)
    if (options.refreshMs) {
      every = setInterval(
        () => {
          if (!hidden()) void refresh()
        },
        Math.max(options.refreshMs, 1_000)
      )
    }
    if (isPublic) void read({ released: true, personal: false })
  }

  const setUser = (id: UserId) => {
    if (closed || id === user) return
    // `initial` survives the session loading, not a change of user.
    if (known || id === null) start = null
    if (id !== undefined) known = true
    user = id
    personal = empty()
    personalSeq++ // whatever is on its way was for somebody else
    attempts = 0
    update()
    if (typeof id === 'string') void read({ released: false, personal: true })
  }

  // The first one comes by itself, once auth knows whether there is a session.
  const following =
    auth && hasPage()
      ? auth.onAuthStateChange((_event, session) => setUser(userOf(session)))
          .data.subscription
      : undefined

  return {
    followsSession: auth !== undefined,
    setUser,
    isEnabled: flag => state.features.has(flag),
    enabled: ({ tag } = {}) => withTag(state, tag).sort(),
    getState: () => state,
    getStateFor: id => {
      if (id === user) return state
      if (guess && guess.id === id && guess.of === state) return guess.state
      guess = { id, of: state, state: stateOf(id) }
      return guess.state
    },
    getInitialStateFor: id => {
      const kind = id === null ? 'null' : typeof id
      let found = pristine.get(kind)
      if (!found) {
        found = compute(id, empty(), empty(), id === null ? null : initial)
        pristine.set(kind, found)
      }
      return found
    },
    refresh,
    subscribe: listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    close: () => {
      closed = true
      following?.unsubscribe()
      clearTimeout(retry)
      clearInterval(every)
      listeners.clear()
      if (hasPage()) {
        document.removeEventListener('visibilitychange', onReturn)
        window.removeEventListener('online', onReturn)
      }
    }
  }
}
