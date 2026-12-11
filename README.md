# @faable/flags

Turn features on and off without deploying. The flags live in
[Faable Flags](https://flags.faable.com), in a closed beta; your app sees a
change within seconds.

```sh
npm install @faable/flags
```

| Import                  | For                                          |
| ----------------------- | -------------------------------------------- |
| `@faable/flags`         | Node 22+: reads and evaluates the flags      |
| `@faable/flags/fastify` | Fastify 5: `req.flags`, `requireFlag`        |
| `@faable/flags/client`  | The browser, without a framework             |
| `@faable/flags/react`   | React 18 and 19: `useFlag`, `<Feature>`      |
| `@faable/flags/testing` | Your tests (`/testing/react` for components) |

A flag is `off`, `preview` (only the people you choose) or `on`. Anything else —
a flag that does not exist, an error, no answer yet — is off.

## With a backend

The backend decides and blocks; the frontend asks it what to show.

```ts
import { createFlags } from '@faable/flags'
import flagsPlugin from '@faable/flags/fastify'

// Reads FAABLE_FLAGS_KEY. `fallback`: on if the flags were never readable.
const flags = createFlags({ logger: app.log, fallback: ['reports'] })

await app.register(flagsPlugin, {
  flags,
  getUserId: req => req.user_id,
  features: { path: '/features', preHandler: authenticate }
})

// 401 if nobody is logged in, 403 if it is not on for them.
app.get(
  '/export',
  { preHandler: [authenticate, app.requireFlag('export')] },
  handler
)

await flags.ready()
```

`requireFlag(['export', 'reports'])` asks for both.

Outside Fastify: `flags.isEnabled('export', { id: userId })`. It never waits and
never throws.

```tsx
import { createFlagsClient, Feature, FlagsProvider } from '@faable/flags/react'
import { auth } from './auth' // your Faable Auth client, from @faable/auth-js

const flags = createFlagsClient({ url: '/features', auth })

<FlagsProvider client={flags}>
  <Feature flag="export" fallback={<NotYet />} loading={<Spinner />}>
    <Export />
  </Feature>
</FlagsProvider>
```

`auth` gives it the user and the token. When the user changes, everything is
forgotten at once.

With another login, say it yourself: `createFlagsClient({ url, getToken })` and
`<FlagsProvider client={flags} userId={…}>`, where `userId` is `undefined` while
the session loads and `null` when nobody is logged in.

`useFlag('export')` is a boolean, false while it loads. `useFlagState('export')`
is `'on'`, `'off'` or `'loading'`. Both, and `<Feature>`, also take a list: all
of them have to be on.

### Whole pages

Say what each path needs, and ask about any of them:

```tsx
import { createFlagRules, useFlagRules } from '@faable/flags/react'

const pages = createFlagRules({
  '/reports/*': 'reports', // /reports and all below it
  '/teams/:id': ['teams', 'profiles'] // both
})

const page = useFlagRules(pages)
page('/reports/2026') // 'on', 'off' or 'loading'
```

Several rules can match a path: it needs the flags of them all. One that no rule
matches is on. While it is `'loading'`, wait: do not redirect. With any router;
where there is no React, `pages.check(path, client.getState())`.

## Without a backend

Use a web key, and Faable Auth for what is in preview:

```ts
const flags = createFlagsClient({
  publicKey: 'flp_…',
  auth,
  fallback: ['reports']
})
```

This **hides**, it does not protect: whoever wants to read your site's code can.
If it must not be reached, block it in a backend.

## Tags

Give your flags tags in Faable Flags and ask for all that is on with one:

```ts
req.flags.enabled({ tag: 'checkout' }) // Fastify
flags.forUser({ id: userId }).enabled({ tag: 'checkout' }) // Node
const { features } = useFlags({ tag: 'checkout' }) // React, a Set
```

A site without a backend gets the tags of what it shows, and only those.

## When something fails

The last answer is kept, in memory and on disk. With neither, only the flags in
`fallback` are on. `flags.status()` says where the answers come from.

Once a feature is out for everybody and stable, add it to `fallback`; later,
remove the check from the code and delete the flag.

## While developing and testing

```ts
createFlags({ overrides: { export: true } }) // ignored in production

import { createTestFlags } from '@faable/flags/testing'
buildApp({ flags: createTestFlags({ on: ['export'] }) })

import { TestFlagsProvider } from '@faable/flags/testing/react'
render(<TestFlagsProvider on={['export']}><Page /></TestFlagsProvider>)
```

Declare your flags, where both your backend and your frontend import them, and a
misspelled one will not compile:

```ts
export const FLAGS = ['reports', 'export'] as const

declare module '@faable/flags' {
  interface Register {
    flags: typeof FLAGS
  }
}
```

Then `Flag`, exported by the package, is the type of their names. And
`createFlags({ expect: FLAGS })` warns in the log of those that are not in
Faable Flags.
