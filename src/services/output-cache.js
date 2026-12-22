import { normalizeLanguage } from './runners.js'

const MAX_ENTRIES = 32
const MAX_CODE_LENGTH = 16_384
const positions = new WeakMap()

// Inkdrop 6.5 passes [value + '\n'] and no lineAt. Index each parsed tree
// once, including nested blocks. A second possible match invalidates the key.
function indexBlocks(root) {
  const index = new Map()
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (Array.isArray(node?.children)) {
      for (const child of node.children) pending.push(child)
    }
    if (node?.type !== 'code' || typeof node.value !== 'string' || node.value.length > MAX_CODE_LENGTH) continue
    const language = normalizeLanguage(node.lang)
    if (!language) continue
    const line = node.position?.start?.line
    for (const text of [node.value, node.value + '\n']) {
      const key = language + text
      index.set(key, index.has(key) ? null : line)
    }
  }
  positions.set(root, index)
  return index
}

export function blockKey(context, props, language, code) {
  const note = context?.metadata?._id
  const title = props.meta?.title ?? props.title ?? ''
  if (typeof note !== 'string' || note.length > 256 || !note.trim() ||
      typeof title !== 'string' || title.length > 256 || code.length > MAX_CODE_LENGTH) return null

  let line = props.lineAt
  const tree = context.mdast
  if (line == null && tree && typeof tree === 'object') {
    const index = positions.get(tree) ?? indexBlocks(tree)
    line = index.get(language + code)
  }
  if (!Number.isSafeInteger(line) || line < 0) return null
  // Retain the exact (bounded) source, not a collision-prone digest.
  return JSON.stringify([note, line, title, language]) + code
}

export function rememberOutput(cache, key, state) {
  if (key == null) return
  cache.delete(key)
  cache.set(key, state)
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value)
}
