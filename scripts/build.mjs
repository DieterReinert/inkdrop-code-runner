import esbuild from 'esbuild'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserHeader, inventory, sha256, variants, verify } from './distribution.mjs'

const { private: development, devDependencies, scripts, ...metadata } = JSON.parse(await readFile('package.json'))
const targets = process.argv.slice(2)
for (const variant of targets.length ? targets : Object.keys(variants)) {
  if (!Object.hasOwn(variants, variant)) throw new Error(`Unknown target: ${variant}`)
  const { version, type, range } = variants[variant]
  const modern = variant === 'modern'
  const root = join('dist', variant)
  const lib = join(root, 'lib')
  const py = join(lib, 'pyodide')
  const manifest = {
    ...metadata, version, type, main: './lib/index.js', engines: { inkdrop: range },
    files: ['lib', 'styles', 'licenses', 'README.md', 'LICENSE.md']
  }
  await rm(root, { recursive: true, force: true })
  await mkdir(py, { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  for (const file of ['README.md', 'LICENSE.md', 'styles/code-runner.css', 'licenses/common', `licenses/${variant}`]) {
    await cp(file, join(root, file), { recursive: true })
  }
  for (const name of ['pyodide.asm.js', 'pyodide.asm.wasm', 'pyodide-lock.json', 'python_stdlib.zip', modern ? 'pyodide.mjs' : 'pyodide.js']) {
    const bytes = await readFile(join('node_modules/pyodide', name))
    await writeFile(join(py, name), modern && name.endsWith('js') ? browserHeader + bytes : bytes)
  }
  if (modern) {
    await cp('node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm', join(lib, 'quickjs.wasm'))
    await cp('src/modern/assets.js', join(py, 'assets.js'))
  }
  const { metafile } = await esbuild.build({
    entryPoints: ['src/index.js', ...modern
      ? ['src/modern/javascript-worker.js', 'src/modern/python-worker.js']
      : ['src/javascript-runner-process.js', 'src/python-runner-process.js']],
    outbase: modern ? undefined : 'src',
    entryNames: '[name]', outdir: lib, bundle: true, metafile: true,
    alias: { '#transport': `./src/${variant}/transport.js` },
    format: modern ? 'esm' : 'cjs',
    platform: modern ? 'browser' : 'node',
    target: modern ? 'chrome120' : 'node18',
    loader: { '.js': 'jsx' },
    define: modern ? { process: 'undefined' } : {},
    external: ['inkdrop', 'react', 'react/jsx-runtime', 'react/jsx-dev-runtime', './pyodide/*']
  })
  verify(root, variant, metafile)
  await writeFile(`dist/${variant}.meta.json`, JSON.stringify(metafile, null, 2))
  const [pack] = JSON.parse(execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', '..'], { cwd: root }))
  const files = inventory(root)
  if (JSON.stringify(files) !== JSON.stringify(pack.files.map(f => f.path).sort())) throw new Error('Incomplete archive')
  const digest = sha256(await readFile(join('dist', pack.filename)))
  await writeFile(`dist/${variant}.sha256`, `${digest}  ${pack.filename}\n`)
  console.log(`${pack.filename}: ${pack.size} bytes (${pack.unpackedSize} unpacked), SHA-256 ${digest}`)
}
