import type { FlagKey, FlagsState } from './client.js'

/** Whether something can be shown. `loading`: it is not known yet. */
export type FlagAnswer = 'on' | 'off' | 'loading'

/** One flag, or several: all of them have to be on. */
export type FlagNeed = FlagKey | readonly FlagKey[]

/** The flags each path needs. See {@link createFlagRules}. */
export type FlagRuleMap = Readonly<Record<string, FlagNeed>>

/** What {@link createFlagRules} gives. In React, use it with `useFlagRules`. */
export interface FlagRules {
  /** The flags a path needs: those of every rule that matches it. */
  flagsFor(path: string): FlagKey[]
  /** Whether they are on. A path that no rule matches is always on. */
  check(
    path: string,
    state: Pick<FlagsState, 'status' | 'features'>
  ): FlagAnswer
}

export const listOf = (need: FlagNeed): readonly FlagKey[] =>
  typeof need === 'string' ? [need] : need

export const answerFor = (
  need: FlagNeed,
  { status, features }: Pick<FlagsState, 'status' | 'features'>
): FlagAnswer =>
  listOf(need).every(flag => features.has(flag))
    ? 'on'
    : status === 'loading'
      ? 'loading'
      : 'off'

/** As a router sees it: no query, no slash at the end, nothing encoded. */
const tidy = (path: string): string => {
  let bare = path.replace(/[?#].*$/s, '')
  try {
    bare = decodeURI(bare)
  } catch {} // a stray %: as it came
  return `/${bare.split('/').filter(Boolean).join('/')}`
}

const toRegExp = (pattern: string): RegExp => {
  const wrong = (why: string) => new Error(`flag rule "${pattern}": ${why}`)
  if (!pattern.startsWith('/')) throw wrong('it has to start with /')
  const parts = pattern.split('/').filter(Boolean)
  const below = parts.at(-1) === '*'
  if (below) parts.pop()
  const source = parts.map(part => {
    if (/^:\w+$/.test(part)) return '/[^/]+'
    if (/[*:?]/.test(part)) {
      throw wrong('use :name for one part, and * only at the end')
    }
    return `/${part.replace(/[.+^${}()|[\]\\]/g, '\\$&')}`
  })
  const end = below ? '(?:/.*)?' : parts.length ? '' : '/'
  return new RegExp(`^${source.join('')}${end}$`, 'i')
}

/**
 * Which flags each path needs. `:id` stands for one part of the path, and
 * `/*` at the end for that path and all below it.
 *
 * Several rules can match a path: it needs the flags of them all. One that no
 * rule matches is on.
 *
 * @example
 * ```ts
 * const pages = createFlagRules({
 *   '/': 'home',
 *   '/reports/*': 'reports',
 *   '/teams/:id': ['teams', 'profiles']
 * })
 *
 * pages.check('/reports/2026', client.getState()) // 'on', 'off' or 'loading'
 * ```
 */
export const createFlagRules = (map: FlagRuleMap): FlagRules => {
  const rules = Object.entries(map).map(
    ([pattern, need]) => [toRegExp(pattern), listOf(need)] as const
  )
  const flagsFor = (path: string): FlagKey[] => {
    const clean = tidy(path)
    const needed = rules.filter(([pattern]) => pattern.test(clean))
    return [...new Set(needed.flatMap(([, flags]) => flags))]
  }
  return {
    flagsFor,
    check: (path, state) => answerFor(flagsFor(path), state)
  }
}
