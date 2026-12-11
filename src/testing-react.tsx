import { type ReactNode, useMemo } from 'react'
import type { FlagKey, FlagsState } from './client.js'
import { FlagsProvider } from './react.js'
import { type TestTags, createTestFlagsClient } from './testing.js'

/** What {@link TestFlagsProvider} takes. */
export interface TestFlagsProviderProps {
  /** The flags that are on: the rest are off. */
  on?: readonly FlagKey[]
  tags?: TestTags
  /** `'loading'`, to see what is shown meanwhile. Default: `'ready'`. */
  status?: FlagsState['status']
  children?: ReactNode
}

/**
 * In place of `<FlagsProvider>` in your tests: no network.
 *
 * @example
 * ```tsx
 * render(
 *   <TestFlagsProvider on={['export']}>
 *     <Page />
 *   </TestFlagsProvider>
 * )
 * ```
 */
export const TestFlagsProvider = ({
  on = [],
  tags,
  status = 'ready',
  children
}: TestFlagsProviderProps) => {
  const names = JSON.stringify([on, tags])
  const client = useMemo(
    () => createTestFlagsClient({ on, tags, status }),
    // The names, not the array: `on={[…]}` is a new one on every render.
    [names, status]
  )
  return (
    <FlagsProvider client={client} userId="test">
      {children}
    </FlagsProvider>
  )
}
