// What a browser bundle gets instead of the server entries. It exports
// nothing on purpose: importing createFlags from here fails the build.
throw new Error(
  '@faable/flags runs on the server: it uses a secret key. In the browser, import @faable/flags/client or @faable/flags/react.'
)
export {}
