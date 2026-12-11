'use client'

import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore
} from 'react'
import { withTag } from './client.js'
import type { FlagKey, FlagsClient, FlagsState, UserId } from './client.js'

export {
  createFlagsClient,
  type FlagKey,
  type FlagsClient,
  type FlagsClientOptions,
  type FlagsState,
  type UserId
} from './client.js'

const Context = createContext<{ client: FlagsClient; userId: UserId } | null>(
  null
)

export interface FlagsProviderProps {
  client: FlagsClient
  /** undefined: the session is still loading. null: nobody is logged in. */
  userId: UserId
  children?: ReactNode
}

export const FlagsProvider = ({
  client,
  userId,
  children
}: FlagsProviderProps) => {
  useEffect(() => client.setUser(userId), [client, userId])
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
  const value = useSyncExternalStore(
    client.subscribe,
    () => pick(client.getStateFor(userId)),
    () => pick(client.getInitialStateFor(userId))
  )
  return { value, client }
}

const whole = (state: FlagsState) => state

/** Whether the flag is on. False while loading: see useFlags().status. */
export const useFlag = (flag: FlagKey): boolean =>
  useFlagsState(state => state.features.has(flag)).value

/** All that is on; with a tag, only what has it. */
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

export interface FeatureProps {
  flag: FlagKey
  children?: ReactNode
  /** Shown when the flag is off. */
  fallback?: ReactNode
  /** Shown while it is not known yet. */
  loading?: ReactNode
}

export const Feature = ({
  flag,
  children,
  fallback = null,
  loading = null
}: FeatureProps) => {
  const { value } = useFlagsState(state =>
    state.features.has(flag)
      ? 'on'
      : state.status === 'loading'
        ? 'loading'
        : 'off'
  )
  return <>{{ on: children, loading, off: fallback }[value]}</>
}
