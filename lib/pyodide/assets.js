// Lexical fetch for the pinned Pyodide modules only. No global override and
// no network fallback, including for optional packages in the upstream lock.
const local = new Map()

export function install(assets) {
  for (const [name, buffer] of Object.entries(assets)) {
    local.set(new URL(name, import.meta.url).href, buffer)
    delete assets[name]
  }
}

export async function readAsset(url) {
  const key = String(url)
  const bytes = local.get(key)
  if (!bytes) throw new Error(`Pyodide asset not bundled: ${key}`)
  local.delete(key)
  const type = key.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
  return new Response(bytes, { headers: { 'Content-Type': type } })
}
