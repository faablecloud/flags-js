// @vitest-environment jsdom
import { type ReactNode, StrictMode, act } from 'react'
import { type Root, createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  Feature,
  type FlagsClient,
  FlagsProvider,
  type UserId,
  createFlagsClient,
  useFlag,
  useFlags
} from '../src/react.js'
import { TestFlagsProvider } from '../src/testing-react.js'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLElement
let root: Root
let client: FlagsClient
let answers: ((body: unknown, status?: number) => Promise<void>)[]
let seen: string[]

const doFetch = (() =>
  new Promise<Response>(resolve => {
    answers.push((body, status = 200) =>
      act(async () => resolve(new Response(JSON.stringify(body), { status })))
    )
  })) as unknown as typeof fetch

beforeEach(() => {
  answers = []
  seen = []
  box = document.createElement('div')
  root = createRoot(box)
  client = createFlagsClient({ url: '/features', fetch: doFetch })
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.close()
})

const Page = () => (
  <Feature flag="x" loading="wait" fallback="no">
    yes
  </Feature>
)
/** Writes down EVERY render, also the ones nobody gets to see. */
const Spy = ({ as }: { as: UserId }) => {
  seen.push(`${as}:${useFlag('x')}`)
  return null
}
const App = ({ user }: { user: UserId }) => (
  <StrictMode>
    <FlagsProvider client={client} userId={user}>
      <Page />
      <Spy as={user} />
    </FlagsProvider>
  </StrictMode>
)
const show = (node: ReactNode) => act(async () => root.render(node))

test('loading, then off or on', async () => {
  await show(<App user={undefined} />)
  expect(box.textContent).toBe('wait')
  await show(<App user="ana" />)
  expect(box.textContent).toBe('wait')
  await answers[0]!({ features: [] })
  expect(box.textContent).toBe('no')
  await act(async () => void client.refresh())
  await answers[1]!({ features: ['x'] })
  expect(box.textContent).toBe('yes')
  await act(async () => void client.refresh())
  await answers[2]!({ features: [] })
  expect(box.textContent).toBe('no')
})

test('an error, or nobody logged in, is off', async () => {
  await show(<App user={null} />)
  expect(box.textContent).toBe('no')
  await show(<App user="ana" />)
  await answers[0]!({}, 500)
  expect(box.textContent).toBe('no')
  expect(seen.some(s => s.endsWith('true'))).toBe(false)
})

test('no render of the next user sees the previous one’s', async () => {
  await show(<App user="ana" />)
  await answers[0]!({ features: ['x'] })
  expect(box.textContent).toBe('yes')
  expect(seen).toContain('ana:true')
  await show(<App user="bob" />)
  expect(box.textContent).toBe('wait')
  await show(<App user={null} />)
  expect(box.textContent).toBe('no')
  expect(seen.filter(s => s.endsWith('true') && !s.startsWith('ana'))).toEqual(
    []
  )
})

test('only who uses a flag that changes renders again', async () => {
  let renders = 0
  const Other = () => {
    renders++
    return <>{String(useFlag('other'))}</>
  }
  await show(
    <FlagsProvider client={client} userId="ana">
      <Other />
    </FlagsProvider>
  )
  const before = renders
  await answers[0]!({ features: ['x'] })
  expect(renders).toBe(before)
})

test('useFlags: the status, and a way to ask again', async () => {
  let got: ReturnType<typeof useFlags> | undefined
  const Reader = () => {
    got = useFlags()
    return null
  }
  await show(
    <FlagsProvider client={client} userId="ana">
      <Reader />
    </FlagsProvider>
  )
  expect(got!.status).toBe('loading')
  await answers[0]!({ features: ['x'] })
  expect(got!.status).toBe('ready')
  expect(got!.features.has('x')).toBe(true)
  await act(async () => void got!.refresh())
  expect(answers).toHaveLength(2)
})

test('rendered on a server, and taken over without complaint', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const initial of [undefined, ['x']]) {
    const c = createFlagsClient({ url: '/f', fetch: doFetch, initial })
    const tree = (
      <FlagsProvider client={c} userId="ana">
        <Page />
      </FlagsProvider>
    )
    const html = renderToString(tree)
    expect(html).toContain(initial ? 'yes' : 'wait')
    const div = document.createElement('div')
    div.innerHTML = html
    let hydrated: Root
    await act(async () => {
      hydrated = hydrateRoot(div, tree)
    })
    expect(div.textContent).toBe(initial ? 'yes' : 'wait')
    await answers.at(-1)!({ features: ['x'] })
    expect(div.textContent).toBe('yes')
    await act(async () => hydrated.unmount())
    c.close()
  }
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
})

test('no provider: says so', () => {
  expect(() => renderToString(<Page />)).toThrow(/FlagsProvider/)
})

test('TestFlagsProvider', async () => {
  await show(
    <TestFlagsProvider on={['x']}>
      <Page />
    </TestFlagsProvider>
  )
  expect(box.textContent).toBe('yes')
  await show(
    <TestFlagsProvider>
      <Page />
    </TestFlagsProvider>
  )
  expect(box.textContent).toBe('no')
  await show(
    <TestFlagsProvider status="loading">
      <Page />
    </TestFlagsProvider>
  )
  expect(box.textContent).toBe('wait')
})

test('useFlags gives what is on with a tag', async () => {
  const Tagged = ({ tag }: { tag?: string }) => (
    <>{[...useFlags({ tag }).features].join()}</>
  )
  const page = (tag?: string) =>
    act(async () =>
      root.render(
        <TestFlagsProvider on={['a', 'b']} tags={{ a: ['shop'], c: ['shop'] }}>
          <Tagged tag={tag} />
        </TestFlagsProvider>
      )
    )
  await page('shop')
  expect(box.textContent).toBe('a')
  await page()
  expect(box.textContent).toBe('a,b')
})
