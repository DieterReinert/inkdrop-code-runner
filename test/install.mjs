import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { inventory, sha256, variants, verify } from '../scripts/distribution.mjs'

export function install(profile, variant) {
  const root = join(profile, 'packages', 'code-runner')
  const staged = resolve('dist', variant)
  const archive = resolve('dist', `code-runner-${variants[variant].version}.tgz`)
  const digest = sha256(readFileSync(archive))
  assert.equal(digest, readFileSync(`dist/${variant}.sha256`, 'utf8').split(' ')[0])
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  execFileSync(tar, ['-xzf', '-', '--strip-components', '1'], { cwd: root, input: readFileSync(archive) })
  verify(root, variant, JSON.parse(readFileSync(`dist/${variant}.meta.json`)))
  assert.deepEqual(inventory(root), inventory(staged))
  for (const file of inventory(root)) {
    assert.equal(sha256(readFileSync(join(root, file))), sha256(readFileSync(join(staged, file))), file)
  }
  return root
}
