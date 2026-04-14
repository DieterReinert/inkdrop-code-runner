import esbuild from 'esbuild'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const currentFile = fileURLToPath(import.meta.url)
const rootDir = path.resolve(path.dirname(currentFile), '..')
const outDir = path.join(rootDir, 'lib')

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

await esbuild.build({
  entryPoints: {
    index: path.join(rootDir, 'src/index.js'),
    'javascript-runner-process': path.join(
      rootDir,
      'src/javascript-runner-process.js'
    ),
    'python-runner-process': path.join(
      rootDir,
      'src/python-runner-process.js'
    )
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: ['node18'],
  outdir: outDir,
  loader: {
    '.js': 'jsx'
  },
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['inkdrop', 'react', 'pyodide'],
  logLevel: 'info'
})
