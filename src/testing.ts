import { type FlagsClient, type FlagsState, withTag } from './client.js'
import type { FlagKey, Flags } from './index.js'

/** The tags of each flag: `{ export: ['shop'] }`. */
export type TestTags = Partial<Record<FlagKey, readonly string[]>>

/** What {@link createTestFlags} gives. */
export interface TestFlags extends Flags {
  /** Turns a flag on or off, as somebody in the console would. */
  set(flag: FlagKey, on: boolean): void
}

/**
 * The flags of your backend, for its tests: no network. `on` is on for
 * everybody, and the rest off.
 *
 * @example
 * ```ts
 * const flags = createTestFlags({ on: ['export'] })
 * const app = buildApp({ flags })
 *
 * flags.set('export', false)
 * ```
 */
export const createTestFlags = (
  options: { on?: readonly FlagKey[]; tags?: TestTags } = {}
): TestFlags => {
  let on: ReadonlySet<string> = new Set(options.on ?? [])
  let revision = 1
  const listeners = new Set<() => void>()
  return {
    ready: async () => {},
    isEnabled: flag => on.has(flag),
    forUser: () => {
      const held = on
      return {
        isEnabled: flag => held.has(flag),
        tagsOf: flag => [...(options.tags?.[flag] ?? [])],
        enabled: ({ tag } = {}) =>
          ([...held] as FlagKey[])
            .filter(
              flag => tag === undefined || options.tags?.[flag]?.includes(tag)
            )
            .sort()
      }
    },
    onChange: listener => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    status: () => ({ source: 'network', revision }),
    close: () => listeners.clear(),
    set: (flag, value) => {
      const next = new Set(on)
      if (value) next.add(flag)
      else next.delete(flag)
      on = next
      revision++
      for (const listener of [...listeners]) listener()
    }
  }
}

/** The flags of your frontend, for its tests: no network. In React, use `TestFlagsProvider`. */
export const createTestFlagsClient = (
  options: {
    on?: readonly FlagKey[]
    tags?: TestTags
    status?: FlagsState['status']
  } = {}
): FlagsClient => {
  const state: FlagsState = {
    status: options.status ?? 'ready',
    features: new Set(options.on ?? []),
    tags: new Map(
      Object.entries(options.tags ?? {}) as [FlagKey, readonly string[]][]
    )
  }
  return {
    setUser: () => {},
    isEnabled: flag => state.features.has(flag),
    enabled: ({ tag } = {}) => withTag(state, tag).sort(),
    getState: () => state,
    getStateFor: () => state,
    getInitialStateFor: () => state,
    refresh: async () => {},
    subscribe: () => () => {},
    close: () => {}
  }
}
