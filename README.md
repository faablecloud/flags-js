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

Declare your flags and a misspelled one will not compile:

```ts
declare module '@faable/flags' {
  interface FlagRegistry {
    reports: true
    export: true
  }
}
```
