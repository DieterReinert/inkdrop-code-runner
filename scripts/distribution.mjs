import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { hashes } from '../src/utils/asset-hashes.js'

export const variants = {
  legacy: { version: '0.1.1', type: 'commonjs', range: '>=5.8.0 <6.5.0' },
  modern: { version: '0.2.0', type: 'module', range: '>=6.5.0 <7.0.0' }
}

// Electron 44 exposes Node even in module workers. Select the browser branches
// without changing the worker global or rewriting minified vendor internals.
export const browserHeader = `const process = undefined, require = undefined;
import { readAsset as fetch } from './assets.js';
`
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function inventory(root) {
  return readdirSync(root, { recursive: true }).filter(f => statSync(join(root, f)).isFile())
    .map(f => f.replaceAll('\\', '/')).sort()
}

export function verify(root, variant, meta) {
  const read = file => readFileSync(join(root, file))
  const files = inventory(root)
  const modern = variant === 'modern'
  const pkg = JSON.parse(read('package.json'))
  const spec = variants[variant]
  assert.equal(pkg.name, 'code-runner')
  assert.equal(pkg.version, spec.version)
  assert.equal(pkg.engines.inkdrop, spec.range)
  assert.equal(pkg.type, spec.type)
  assert.equal(pkg.main, './lib/index.js')
  assert.deepEqual(pkg.styleSheets, ['code-runner.css'])
  for (const key of ['dependencies', 'optionalDependencies', 'devDependencies', 'scripts']) assert.ok(!pkg[key], key)
  const required = ['LICENSE.md', 'README.md', 'styles/code-runner.css', 'lib/index.js',
    ...['common', variant].flatMap(dir => inventory(`licenses/${dir}`).map(file => `licenses/${dir}/${file}`)),
    ...modern
      ? ['lib/javascript-worker.js', 'lib/python-worker.js', 'lib/pyodide/assets.js']
      : ['lib/javascript-runner-process.js', 'lib/python-runner-process.js']]
  for (const file of required) assert.ok(files.includes(file), `Missing ${file}`)
  for (const file of files) {
    assert.doesNotMatch(file, /(^|\/)(?:aux|prn|nul|con|com\d|lpt\d)(?:[./]|$)/i)
    assert.doesNotMatch(file, /(^|\/)(?:src|test|node_modules)\/|\.map$/)
    assert.doesNotMatch(file, modern ? /runner-process|pyodide\/pyodide\.js$|licenses\/legacy\// : /-worker|quickjs|\.mjs$|licenses\/modern\//)
  }
  for (const [name, digest] of Object.entries(hashes)) {
    if (modern ? name === 'pyodide.js' : ['quickjs.wasm', 'pyodide.mjs'].includes(name)) continue
    const file = name === 'quickjs.wasm' ? `lib/${name}` : `lib/pyodide/${name}`
    assert.ok(files.includes(file), `Missing ${file}`)
    let bytes = read(file)
    if (modern && name.endsWith('js')) {
      assert.equal(bytes.subarray(0, browserHeader.length).toString(), browserHeader)
      bytes = bytes.subarray(browserHeader.length)
    }
    assert.equal(sha256(bytes), digest, `Mismatched ${file}`)
  }
  for (const input of Object.keys(meta.inputs)) {
    assert.doesNotMatch(input, /node_modules\/react(?:-dom)?\//)
    assert.doesNotMatch(input, modern ? /legacy\/|runner-process|json-lines/ : /modern\/|quickjs/)
  }
  if (!modern) return
  const imports = entry => entry.endsWith('/index.js') ? ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'inkdrop'] :
    entry.endsWith('/python-worker.js') ? ['./pyodide/pyodide.mjs', './pyodide/pyodide.asm.js', './pyodide/assets.js'] : []
  for (const [entry, output] of Object.entries(meta.outputs)) {
    for (const dep of output.imports) {
      assert.ok(imports(entry).includes(dep.path), `Unavailable import ${dep.path} in ${entry}`)
    }
  }
  for (const file of files.filter(f => /\.m?js$/.test(f) && !['lib/pyodide/pyodide.mjs', 'lib/pyodide/pyodide.asm.js'].includes(f))) {
    const source = read(file).toString()
    assert.doesNotMatch(source, /\brequire\s*\(|\b__require\b|\bprocess\b|\bBuffer\b|\b__dirname\b|\b__filename\b|node:|https?:\/\/|\bimport\s*\(/, file)
    for (const [, path] of source.matchAll(/\b(?:import|from)\s*["']([^"']+)["']/g)) {
      assert.ok(imports(file).includes(path), `Unavailable import ${path} in ${file}`)
    }
  }
}
