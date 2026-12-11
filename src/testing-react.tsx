import { type ReactNode, useMemo } from 'react'
import type { FlagKey, FlagsState } from './client.js'
import { FlagsProvider } from './react.js'
import { createTestFlagsClient } from './testing.js'

export interface TestFlagsProviderProps {
  on?: FlagKey[]
  status?: FlagsState['status']
  children?: ReactNode
}

export const TestFlagsProvider = ({
  on = [],
  status = 'ready',
  children
}: TestFlagsProviderProps) => {
  const names = on.join()
  const client = useMemo(
    () => createTestFlagsClient({ on, status }),
    // The names, not the array: `on={[…]}` is a new one on every render.
    [names, status]
  )
  return (
    <FlagsProvider client={client} userId="test">
      {children}
    </FlagsProvider>
  )
}
