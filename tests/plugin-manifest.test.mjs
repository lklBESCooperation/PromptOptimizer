import { describe, expect, it } from 'vitest'
import { validatePlugin } from '../scripts/validate-plugin.mjs'

describe('Prompt Optimizer plugin manifest & tree contract', () => {
  it('satisfies Orca v2 manifest, zero-dependency, and artifact integrity checks', () => {
    const result = validatePlugin()
    expect(result.manifest.id).toBe('prompt-optimizer')
    expect(result.manifest.publisher).toBe('lklbescooperation')
    expect(result.manifest.version).toBe(result.pkg.version)
    expect(result.manifest.capabilities.map((c) => c.kind)).toEqual([
      'composer:prompt',
      'storage:own',
      'settings:own',
      'secrets:own'
    ])
    expect(result.runtimeTree.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(result.fullTree.hash).toMatch(/^[0-9a-f]{64}$/)
  })
})
