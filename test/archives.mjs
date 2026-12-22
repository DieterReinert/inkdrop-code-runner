import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inventory, verify } from '../scripts/distribution.mjs'
import { install } from './install.mjs'

const profile = mkdtempSync(join(tmpdir(), 'Code Runner 新規 '))
try {
  for (const variant of ['legacy', 'modern']) {
    const root = install(profile, variant)
    const meta = JSON.parse(readFileSync(`dist/${variant}.meta.json`))
    const check = () => verify(root, variant, meta)
    let count = 0
    for (const file of inventory(root)) {
      const name = join(root, file)
      renameSync(name, name + '.absent')
      assert.throws(check, undefined, `did not detect missing ${file}`)
      renameSync(name + '.absent', name)
      count++
    }
    function change(file, bytes, diagnostic) {
      const name = join(root, file)
      const saved = readFileSync(name)
      writeFileSync(name, bytes)
      assert.throws(check, diagnostic, file)
      writeFileSync(name, saved)
      count++
    }
    change('lib/pyodide/pyodide.asm.wasm', 'wrong version', /Mismatched/)
    const manifest = JSON.parse(readFileSync(join(root, 'package.json')))
    for (const wrong of [{ main: './lib/index' }, { styleSheets: ['styles/code-runner.css'] },
      { type: 'invalid' }, { engines: { inkdrop: '>=5.8.0' } }, { dependencies: { react: '*' } }]) {
      change('package.json', JSON.stringify({ ...manifest, ...wrong }), assert.AssertionError)
    }
    if (variant === 'modern') {
      for (const invalid of ['require("fs")', 'import "electron"', 'import("other-package")',
        'import "react"', 'window.process.env', 'fetch("https://cdn.example/runtime")', 'global.Buffer']) {
        change('lib/python-worker.js', invalid, assert.AssertionError)
      }
      for (const invalid of ['node_modules/react/index.js', 'src/javascript-runner-process.js']) {
        meta.inputs[invalid] = {}
        assert.throws(check, assert.AssertionError)
        delete meta.inputs[invalid]
        count++
      }
    }
    check()
    console.log(`${variant}: ${count} broken package/graph variants rejected; restored control passed`)
  }
} finally {
  rmSync(profile, { recursive: true, force: true })
}
