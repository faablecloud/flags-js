export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `{ flag: [tag, …] }`. What is not that is no tags, never an error. */
export const parseTags = (raw: unknown): Map<string, string[]> =>
  new Map(
    Object.entries(isObject(raw) ? raw : {}).filter(
      (entry): entry is [string, string[]] =>
        Array.isArray(entry[1]) && entry[1].every(t => typeof t === 'string')
    )
  )
