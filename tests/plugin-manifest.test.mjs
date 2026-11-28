import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { validatePlugin } from '../scripts/validate-plugin.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('Prompt Optimizer plugin manifest & tree contract', () => {
  it('satisfies Orca v2 manifest, zero-dependency, and artifact integrity checks', () => {
    const result = validatePlugin()
    expect(result.manifest.id).toBe('prompt-optimizer')
    expect(result.manifest.publisher).toBe('lklbescooperation')
    expect(result.manifest.version).toBe('1.2.0')
    expect(result.manifest.version).toBe(result.pkg.version)
    expect(result.manifest.icon).toBe('images/icon.png')
    expect(result.manifest.cover).toMatchObject({
      path: 'images/cover.png'
    })
    expect(result.manifest.cover.alt.length).toBeGreaterThan(0)
    expect(result.manifest.capabilities.map((c) => c.kind)).toEqual([
      'composer:prompt',
      'storage:own',
      'settings:own',
      'secrets:own'
    ])
    expect(result.runtimeTree.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(result.fullTree.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('aligns popover and settings page styles with host light/dark themes and adaptive height', () => {
    const popoverHtml = readFileSync(join(repoRoot, 'ui/popover.html'), 'utf8')
    const pageHtml = readFileSync(join(repoRoot, 'ui/page.html'), 'utf8')

    for (const html of [popoverHtml, pageHtml]) {
      expect(html).toContain(':root.dark')
      expect(html).toContain(':root:not(.light)')
      expect(html).toContain('light-dark(')
      expect(html.match(/--fallback-fg:/g)?.length ?? 0).toBe(1)
      expect(html).toContain('--fallback-success')
      expect(html).not.toContain('#16a34a')
      expect(html).toContain('--orca-radius')
    }

    expect(popoverHtml).toContain('height: auto;')
    expect(popoverHtml).toContain('padding: 7px 8px 7px 14px;')
    expect(popoverHtml).toContain('scrollbar-width: thin;')
    expect(popoverHtml).toContain('overflow-x: hidden;')
    expect(popoverHtml).toContain('-webkit-line-clamp: 2;')
  })
})
