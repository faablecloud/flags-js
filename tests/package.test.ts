import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { expect, test } from 'vitest'

// What gets published: needs `npm run build` first. Inside the repository,
// so that `@faable/flags` resolves to itself through its own `exports`.
const dir = () => mkdtempSync(join(resolve('node_modules'), '.t-'))

const bundle = (code: string) => {
  const root = dir()
  writeFileSync(join(root, 'main.js'), code)
  return build({
    root,
    configFile: false,
    logLevel: 'silent',
    build: { write: false, lib: { entry: 'main.js', formats: ['es'] } }
  })
}

test.each(['@faable/flags', '@faable/flags/fastify'])(
  '%s cannot end up in a browser',
  async entry => {
    const imported = entry === '@faable/flags' ? '{ createFlags as x }' : 'x'
    await expect(
      bundle(`import ${imported} from '${entry}'; console.log(x)`)
    ).rejects.toThrow()
  }
)

test.each([
  "import { createFlagsClient as x } from '@faable/flags/client'; console.log(x)",
  "import { useFlag as x } from '@faable/flags/react'; console.log(x)"
])('%s can, and brings no server along', async code => {
  const out = JSON.stringify(await bundle(code))
  expect(out).not.toContain('FAABLE_FLAGS_KEY')
  expect(out).not.toContain('node:')
})

test('plain Node: every entry loads, and testing needs no React', () => {
  const run = (code: string) =>
    execFileSync('node', ['--input-type=module', '-e', code], {
      encoding: 'utf8'
    })
  const out = run(`
    for (const e of ['', '/fastify', '/client', '/react', '/testing', '/testing/react'])
      console.log(Object.keys(await import('@faable/flags' + e)).join())
  `)
  expect(out.trim().split('\n')).toHaveLength(6)
  expect(
    execFileSync('cat', ['dist/testing.js'], { encoding: 'utf8' })
  ).not.toMatch(/from ['"]react/)
})

test('declared flags: a misspelled one does not compile', () => {
  const root = dir()
  const file = join(root, 'a.tsx')
  const check = (flag: string, declared: string) => {
    writeFileSync(
      file,
      `import { createFlags, type Flag } from '@faable/flags'
       import { Feature, useFlag } from '@faable/flags/react'
       declare module '@faable/flags' { ${declared} }
       createFlags().isEnabled('${flag}')
       export const named: Flag = '${flag}'
       export const A = () => { useFlag('${flag}'); return <Feature flag="${flag}" /> }`
    )
    try {
      execFileSync('npx', [
        'tsc',
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--ignoreConfig',
        '--module',
        'nodenext',
        '--jsx',
        'react-jsx',
        '--types',
        'node',
        file
      ])
      return 0
    } catch (err) {
      return String((err as { stdout: Buffer }).stdout).split('TS2').length - 1
    }
  }
  for (const declared of [
    'interface FlagRegistry { reports: true }',
    "interface Register { flags: readonly ['reports', 'export'] }"
  ]) {
    expect(check('reports', declared)).toBe(0)
    expect(check('repotrs', declared)).toBe(4)
  }
}, 60_000)
