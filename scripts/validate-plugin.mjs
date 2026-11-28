import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_PLUGIN_FILES = 2_000
const MAX_PLUGIN_TOTAL_BYTES = 50 * 1024 * 1024
const WINDOWS_RESERVED_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const RUNTIME_TOP_ENTRIES = new Set([
  'orca-plugin.json',
  'LICENSE',
  'README.md',
  'worker',
  'ui',
  'images'
])
const SKIPPED_TREE_NAMES = new Set(['.git', '.orca', 'node_modules'])

function hashLength(hash, length) {
  const framedLength = Buffer.allocUnsafe(8)
  framedLength.writeBigUInt64BE(BigInt(length))
  hash.update(framedLength)
}

function validateSegment(segment) {
  if (!segment || segment === '.' || segment === '..') {
    return 'empty or traversal path segment'
  }
  if (WINDOWS_RESERVED_NAMES.test(segment)) {
    return 'Windows reserved device name'
  }
  if (/[<>:"|?*\x00-\x1f]/.test(segment)) {
    return 'illegal filename character'
  }
  return null
}

function verifyExactRelativeFile(root, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error(`${label} must be a non-empty relative path`)
  }
  if (isAbsolute(relPath) || relPath.includes('\\')) {
    throw new Error(`${label} must use forward-slash relative paths: ${relPath}`)
  }
  const segments = relPath.split('/')
  let current = root
  for (const segment of segments) {
    const err = validateSegment(segment)
    if (err) {
      throw new Error(`${label} has unsafe segment "${segment}": ${err}`)
    }
    const entries = readdirSync(current, { withFileTypes: true })
    const exactMatch = entries.find((entry) => entry.name === segment)
    if (!exactMatch) {
      throw new Error(`${label} missing (or case-mismatched) path segment "${segment}" in ${relPath}`)
    }
    current = join(current, segment)
  }
  const target = resolve(root, relPath)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} escapes plugin root: ${relPath}`)
  }
  const stat = lstatSync(target)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular non-symlink file: ${relPath}`)
  }
}

export function hashPluginDirectory(root, { runtimeOnly = false } = {}) {
  const files = []
  let entriesVisited = 0
  let totalBytes = 0

  const visit = (directory) => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0
    )
    for (const entry of entries) {
      if (SKIPPED_TREE_NAMES.has(entry.name)) {
        continue
      }
      if (runtimeOnly && directory === root && !RUNTIME_TOP_ENTRIES.has(entry.name)) {
        continue
      }
      const segErr = validateSegment(entry.name)
      if (segErr) {
        throw new Error(`unsafe path segment "${entry.name}": ${segErr}`)
      }
      const entryPath = join(directory, entry.name)
      const metadata = lstatSync(entryPath)
      entriesVisited += 1
      if (entriesVisited > MAX_PLUGIN_FILES) {
        throw new Error(`plugin exceeds the ${MAX_PLUGIN_FILES}-entry limit`)
      }
      if (metadata.isSymbolicLink()) {
        throw new Error(`plugin contains a symlink: ${relative(root, entryPath)}`)
      }
      if (metadata.isDirectory()) {
        visit(entryPath)
      } else if (metadata.isFile()) {
        totalBytes += metadata.size
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          throw new Error(`plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`)
        }
        files.push({ path: entryPath, size: metadata.size })
      } else {
        throw new Error(`plugin contains unsupported entry: ${relative(root, entryPath)}`)
      }
    }
  }

  visit(root)

  const hash = createHash('sha256').update('orca-plugin-tree-v1\0')
  for (const file of files) {
    const relPath = relative(root, file.path).replaceAll('\\', '/')
    hashLength(hash, Buffer.byteLength(relPath, 'utf8'))
    hash.update(relPath, 'utf8')
    hashLength(hash, file.size)
    hash.update(readFileSync(file.path))
  }
  return {
    hash: hash.digest('hex'),
    fileCount: files.length,
    totalBytes
  }
}

export function validatePlugin(root = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const manifestPath = join(root, 'orca-plugin.json')
  const pkgPath = join(root, 'package.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`missing orca-plugin.json at ${manifestPath}`)
  }
  if (!existsSync(pkgPath)) {
    throw new Error(`missing package.json at ${pkgPath}`)
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

  if (manifest.manifestVersion !== 2) {
    throw new Error(`expected manifestVersion 2, got ${manifest.manifestVersion}`)
  }
  if (manifest.execution !== 'trusted-worker') {
    throw new Error(`expected execution "trusted-worker", got ${manifest.execution}`)
  }
  if (manifest.id !== 'prompt-optimizer') {
    throw new Error(`expected id "prompt-optimizer", got ${manifest.id}`)
  }
  if (manifest.publisher !== 'lklbescooperation') {
    throw new Error(`expected publisher "lklbescooperation", got ${manifest.publisher}`)
  }
  if (typeof manifest.$schema !== 'string' || !manifest.$schema.startsWith('https://')) {
    throw new Error(`$schema must be a remote HTTPS URL, got ${manifest.$schema}`)
  }
  if (typeof manifest.version !== 'string' || manifest.version !== pkg.version) {
    throw new Error(
      `manifest version (${manifest.version}) must match package.json version (${pkg.version})`
    )
  }
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    throw new Error('package.json must not declare runtime dependencies')
  }
  if (!manifest.engines || typeof manifest.engines.orca !== 'string' || !manifest.engines.orca) {
    throw new Error('engines.orca must be a non-empty string')
  }

  verifyExactRelativeFile(root, manifest.main, 'manifest.main')

  if (manifest.icon) {
    verifyExactRelativeFile(root, manifest.icon, 'manifest.icon')
    const iconStat = lstatSync(resolve(root, manifest.icon))
    if (iconStat.size > 256 * 1024) {
      throw new Error(`manifest.icon exceeds 256 KB limit: ${iconStat.size} bytes`)
    }
  }
  if (manifest.cover) {
    if (typeof manifest.cover !== 'object' || typeof manifest.cover.alt !== 'string' || !manifest.cover.alt.trim()) {
      throw new Error('manifest.cover.alt must be a non-empty string')
    }
    verifyExactRelativeFile(root, manifest.cover.path, 'manifest.cover.path')
    const coverStat = lstatSync(resolve(root, manifest.cover.path))
    if (coverStat.size > 1024 * 1024) {
      throw new Error(`manifest.cover.path exceeds 1024 KB limit: ${coverStat.size} bytes`)
    }
  }
  if (Array.isArray(manifest.screenshots)) {
    for (let i = 0; i < manifest.screenshots.length; i += 1) {
      const item = manifest.screenshots[i]
      if (!item || typeof item.alt !== 'string' || !item.alt.trim()) {
        throw new Error(`manifest.screenshots[${i}].alt must be a non-empty string`)
      }
      verifyExactRelativeFile(root, item.path, `manifest.screenshots[${i}].path`)
    }
  }

  const composerActions = manifest.contributes?.composerActions ?? []
  for (const action of composerActions) {
    if (action.entry) {
      verifyExactRelativeFile(root, action.entry, `composerAction(${action.id}).entry`)
    }
  }
  const pages = manifest.contributes?.pages ?? []
  for (const page of pages) {
    if (page.entry) {
      verifyExactRelativeFile(root, page.entry, `page(${page.id}).entry`)
    }
  }

  const fullTree = hashPluginDirectory(root, { runtimeOnly: false })
  const runtimeTree = hashPluginDirectory(root, { runtimeOnly: true })

  return {
    manifest,
    pkg,
    fullTree,
    runtimeTree
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = validatePlugin()
  console.log(
    `[validate-plugin] OK — ${result.manifest.publisher}.${result.manifest.id}@${result.manifest.version}`
  )
  console.log(
    `[validate-plugin] full tree:    ${result.fullTree.fileCount} files, ${result.fullTree.totalBytes} bytes, sha256=${result.fullTree.hash}`
  )
  console.log(
    `[validate-plugin] runtime tree: ${result.runtimeTree.fileCount} files, ${result.runtimeTree.totalBytes} bytes, sha256=${result.runtimeTree.hash}`
  )
}
