// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import {
  Feature,
  createFlagRules,
  useFlag,
  useFlagRules,
  useFlagState
} from '../src/react.js'
import { TestFlagsProvider } from '../src/testing-react.js'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const rules = createFlagRules({
  '/': ['home', 'news'],
  '/shop/*': 'shop',
  '/shop/:id/stock': 'stock',
  '/team/:id/*': 'team',
  '/a.b': 'dot'
})

test.each([
  ['/', ['home', 'news']],
  ['', ['home', 'news']],
  ['/?a=1#b', ['home', 'news']],
  ['/shop', ['shop']],
  ['/shop/', ['shop']],
  ['/shopping', []],
  ['/shop/1', ['shop']],
  ['/shop/1/stock', ['shop', 'stock']],
  ['/shop/1/stock?q=/x', ['shop', 'stock']],
  ['/shop/1/2/stock', ['shop']],
  ['/SHOP//1', ['shop']],
  ['/sh%6Fp', ['shop']],
  ['/shop/%', ['shop']],
  ['/team', []],
  ['/team/', []],
  ['/team/1', ['team']],
  ['/team/1/x/y', ['team']],
  ['/a.b', ['dot']],
  ['/axb', []],
  ['/other', []]
])('%s needs %j', (path, flags) => {
  expect(rules.flagsFor(path)).toEqual(flags)
})

test('/* is everything', () => {
  const all = createFlagRules({ '/*': 'x' })
  expect(all.flagsFor('/')).toEqual(['x'])
  expect(all.flagsFor('/a/b')).toEqual(['x'])
})

test.each(['shop', '/a/*/b', '/a*', '/:id?', '/a:b'])(
  'the rule %s is refused',
  pattern => {
    expect(() => createFlagRules({ [pattern]: 'x' })).toThrow(pattern)
  }
)

test('all of them on; loading is not off; no rule, always on', () => {
  const check = (path: string, status: any, ...on: string[]) =>
    rules.check(path, { status, features: new Set(on) })
  expect(check('/', 'ready', 'home', 'news')).toBe('on')
  expect(check('/', 'ready', 'home')).toBe('off')
  expect(check('/', 'loading', 'home')).toBe('loading')
  expect(check('/', 'loading', 'home', 'news')).toBe('on')
  expect(check('/', 'error')).toBe('off')
  expect(check('/other', 'loading')).toBe('on')
})

const BOTH = ['home', 'news'] as const
const Page = () => {
  const page = useFlagRules(rules)
  return (
    <>
      {[page('/'), useFlagState(BOTH), String(useFlag(BOTH))].join()}
      <Feature flag={BOTH} loading=" wait" fallback=" no">
        {' yes'}
      </Feature>
    </>
  )
}

test('the hooks, with several flags', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  const show = async (status: 'loading' | 'ready', on: readonly string[]) => {
    await act(async () =>
      root.render(
        <TestFlagsProvider on={on} status={status}>
          <Page />
        </TestFlagsProvider>
      )
    )
    return box.textContent
  }
  expect(await show('loading', [])).toBe('loading,loading,false wait')
  expect(await show('ready', ['home'])).toBe('off,off,false no')
  expect(await show('ready', BOTH)).toBe('on,on,true yes')
  await act(async () => root.unmount())
})
