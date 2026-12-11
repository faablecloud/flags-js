import { type ReactNode, useMemo } from 'react'
import type { FlagKey, FlagsState } from './client.js'
import { FlagsProvider } from './react.js'
import { type TestTags, createTestFlagsClient } from './testing.js'

export interface TestFlagsProviderProps {
  on?: FlagKey[]
  tags?: TestTags
  status?: FlagsState['status']
  children?: ReactNode
}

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
