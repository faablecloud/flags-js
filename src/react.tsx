'use client'

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore
} from 'react'
import { withTag } from './client.js'
import type { FlagsClient, FlagsState, UserId } from './client.js'
import {
  type FlagAnswer,
  type FlagNeed,
  type FlagRules,
  answerFor
} from './rules.js'

export {
  createFlagRules,
  createFlagsClient,
  type FlagAnswer,
  type Flag,
  type FlagKey,
  type FlagNeed,
  type FlagRuleMap,
  type FlagRules,
  type FlagsAuth,
  type FlagsClient,
  type FlagsClientOptions,
  type FlagsState,
  type UserId
} from './client.js'

const Context = createContext<{ client: FlagsClient; userId: UserId } | null>(
  null
)

/** What {@link FlagsProvider} takes. */
export interface FlagsProviderProps {
  /** The one `createFlagsClient` gives you. */
  client: FlagsClient
  /**
   * Not needed by a client with `auth`. Otherwise: undefined while the
   * session loads, null when nobody is logged in.
   */
  userId?: UserId
  children?: ReactNode
}

/**
 * Gives the flags to everything inside. At the top of your app.
 *
 * @example
 * ```tsx
 * const flags = createFlagsClient({ url: '/features', auth })
 *
 * <FlagsProvider client={flags}>
 *   <App />
 * </FlagsProvider>
 * ```
 */
export const FlagsProvider = (props: FlagsProviderProps) => {
  const { client, userId, children } = props
  const follows = client.followsSession === true
  if (!follows && !('userId' in props)) {
    throw new Error('<FlagsProvider> needs `userId`, or a client with `auth`')
  }
  useEffect(() => {
    if (!follows) client.setUser(userId)
  }, [client, follows, userId])
  const value = useMemo(() => ({ client, userId }), [client, userId])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

/**
 * Asks for the state OF THIS USER rather than the current one: on a change
 * of user the first render comes before the effect above, and must not show
 * the previous one's.
 */
const useFlagsState = <T,>(
  pick: (state: FlagsState) => T
): { value: T; client: FlagsClient } => {
  const context = useContext(Context)
  if (!context) throw new Error('No <FlagsProvider> above this component')
  const { client, userId } = context
  const follows = client.followsSession === true
  const value = useSyncExternalStore(
    client.subscribe,
    () => pick(follows ? client.getState() : client.getStateFor(userId)),
    () => pick(client.getInitialStateFor(follows ? undefined : userId))
  )
  return { value, client }
}

const whole = (state: FlagsState) => state

/**
 * Whether the flag is on. With several, whether they all are.
 *
 * False while it loads: to tell that apart, {@link useFlagState}.
 *
 * @example
 * ```tsx
 * const canExport = useFlag('export')
 * const both = useFlag(['export', 'reports'])
 * ```
 */
export const useFlag = (flag: FlagNeed): boolean =>
  useFlagsState(state => answerFor(flag, state) === 'on').value

/**
 * Like {@link useFlag}, telling `'loading'` from `'off'`. For what must wait
 * until it is known, like a redirect.
 *
 * @example
 * ```tsx
 * const reports = useFlagState('reports')
 * if (reports === 'loading') return <Spinner />
 * if (reports === 'off') return <Navigate to="/" />
 * ```
 */
export const useFlagState = (flag: FlagNeed): FlagAnswer =>
  useFlagsState(state => answerFor(flag, state)).value

/**
 * Tells whether a path can be shown, by the rules of {@link createFlagRules}.
 *
 * @example
 * ```tsx
 * const pages = createFlagRules({ '/reports/*': 'reports' })
 *
 * const page = useFlagRules(pages)
 * page('/reports/2026') // 'on', 'off' or 'loading'
 * ```
 */
export const useFlagRules = (
  rules: FlagRules
): ((path: string) => FlagAnswer) => {
  const { value } = useFlagsState(whole)
  return useCallback(path => rules.check(path, value), [rules, value])
}

/**
 * All the flags that are on; with a tag, only those that have it.
 *
 * To know about one, {@link useFlag}: it renders again only when that one
 * changes.
 *
 * @example
 * ```tsx
 * const { features, status } = useFlags({ tag: 'checkout' })
 * features.has('coupons')
 * ```
 */
export const useFlags = ({ tag }: { tag?: string } = {}): FlagsState & {
  refresh(): Promise<void>
} => {
  const { value, client } = useFlagsState(whole)
  return useMemo(() => {
    const { status, tags } = value
    const features = new Set(withTag(value, tag))
    return { status, features, tags, refresh: client.refresh }
  }, [value, client, tag])
}

/** What {@link Feature} takes. */
export interface FeatureProps {
  /** One, or several: all of them have to be on. */
  flag: FlagNeed
  /** Shown when it is on. */
  children?: ReactNode
  /** Shown when the flag is off. */
  fallback?: ReactNode
  /** Shown while it is not known yet. */
  loading?: ReactNode
}

/**
 * Shows its children when the flag is on.
 *
 * @example
 * ```tsx
 * <Feature flag="export" fallback={<NotYet />} loading={<Spinner />}>
 *   <Export />
 * </Feature>
 * ```
 */
export const Feature = ({
  flag,
  children,
  fallback = null,
  loading = null
}: FeatureProps) => {
  const answer = useFlagState(flag)
  return <>{{ on: children, loading, off: fallback }[answer]}</>
}
