import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import semver from 'semver'
import { create, extract } from 'tar'
import { inventory, sha256 } from '../scripts/distribution.mjs'

// See docs/registry.md for the public metadata sample and optional IPM replay.
const name = 'code-runner'
const original = '0.1.0'
const legacy = '0.1.1'
const modern = '0.2.0'
const dist = new URL('../dist/', import.meta.url)
const built = existsSync(dist)

function distribution(flavor, version, range) {
  const root = new URL(`${flavor}/`, dist)
  const expected = { name, version, main: './lib/index.js', engines: { inkdrop: range } }
  if (!built) return expected
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  for (const key of Object.keys(expected)) assert.deepEqual(pkg[key], expected[key], `${flavor}: ${key}`)
  assert.equal(pkg.type ?? 'commonjs', flavor === 'modern' ? 'module' : 'commonjs', `${flavor}: type`)
  assert.ok(existsSync(new URL(pkg.main, root)), `${flavor}: missing ${pkg.main}`)
  for (const key of ['dependencies', 'optionalDependencies', 'scripts']) {
    assert.deepEqual(Object.keys(pkg[key] ?? {}), [], `${flavor}: unexpected ${key}`)
  }
  return pkg
}

const versions = {
  [original]: { name, version: original, engines: { inkdrop: '>=5.8.0 <7.0.0' } },
  [legacy]: distribution('legacy', legacy, '>=5.8.0 <6.5.0'),
  [modern]: distribution('modern', modern, '>=6.5.0 <7.0.0')
}
const info = { name, releases: { latest: modern }, metadata: versions[modern], versions }
const hosts = [
  ['5.7.9', null], ['5.8.0', legacy], ['5.9.0', legacy], ['6.0.0', legacy],
  ['6.3.0', legacy], ['6.4.0', legacy], ['6.4.99', legacy], ['6.5.0-beta.1', modern],
  ['6.5.0', modern], ['6.5.1', modern], ['6.99.99', modern], ['7.0.0-beta.1', null], ['7.0.0', null]
]

// An independent contract for these three ranges, not an IPM implementation.
// None includes IPM's extra 4.7.0 candidate. Desktop Install sees only metadata.
for (const [host, expected] of hosts) {
  const normalized = host.split('-')[0]
  const compatible = version => semver.satisfies(normalized, versions[version].engines.inkdrop)
  const matches = [legacy, modern].filter(compatible)
  assert.deepEqual(matches, expected ? [expected] : [], host)
  assert.equal(compatible(original), expected !== null, `${host}: published range`)
  assert.equal(compatible(info.metadata.version), expected === modern, `${host}: 6.3 Install filter`)
}
assert.ok(!Object.values(versions).some(pkg => semver.satisfies('4.7.0', pkg.engines.inkdrop)))
assert.ok(semver.lt(original, legacy) && semver.lt(legacy, modern))
console.log(`Registry contract: ${hosts.length} hosts; ${built ? 'both dist manifests' : 'planned fixtures only (no dist)'}`)

// Only compile pinned offline methods. No publish, upload or network client.
function loadCommands(filename) {
  const source = readFileSync(filename, 'utf8')
  assert.equal(createHash('sha256').update(source).digest('hex'),
    '3f8f8aa95d3917cfdd76fc18be3b67ea64b51403602c06fa4097f78e14811db6',
    'Expected unmodified @inkdropapp/ipm@1.2.0 lib/index.js')
  const lines = source.split('\n')
  const section = (first, last) => lines.slice(first - 1, last).join('\n')
  const commands = compileFunction([
    'const { mkdir, rm, access } = fs',
    section(43, 291), // normalizeVersion, resolver, outdated, install
    section(352, 491), // publish file filter
    section(816, 844), // update
    `const packer = { ${section(631, 650)} }`,
    'return { normalizeVersion, getLatestCompatibleVersion, CommandInstall, CommandUpdate, CommandGetOutdated, createPackFilter, packer }'
  ].join('\n'), ['semver', 'path', 'logger', 'readFile', 'readdir', 'fs', 'create', 'extract'])
  const logger = { info() {}, debug() {}, warn: assert.fail, error: assert.fail }
  const args = [fs, create, extract]
  if (built) return { disk: commands(semver, path, logger, fs.readFile, fs.readdir, ...args), fixture }
  return { fixture }

  function fixture(installed) {
    return commands(semver, path, logger, async () => {
      if (!installed) throw new Error('Not installed')
      return JSON.stringify(versions[installed])
    }, async () => installed ? [name] : [], ...args)
  }
}

async function roundTrip({ CommandInstall, CommandUpdate, packer }) {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'IPM ローカル '))
  try {
    const env = { getInkdropDirectory: () => temp, getCacheDirectory: () => path.join(temp, 'cache') }
    const archives = new Map()
    for (const [flavor, version] of [['legacy', legacy], ['modern', modern]]) {
      const directory = fileURLToPath(new URL(flavor, dist))
      const { filePath } = await packer.createTarball.call({ env }, versions[version], directory)
      archives.set(version, filePath)
      console.log('IPM tarball:', flavor, (await fs.stat(filePath)).size, 'bytes')
    }
    const registry = {
      getPackageInfo: async () => info,
      downloadPackageTarball: async (pkg, version, target) => {
        assert.equal(pkg, name)
        await fs.copyFile(archives.get(version), target)
      }
    }
    const root = path.join(temp, 'packages', name)
    const settings = path.join(temp, 'config.json')
    const preferences = '{"code-runner":{"timeoutMs":2345,"preloadPython":true}}'
    await fs.writeFile(settings, preferences)
    for (const [cmd, host, pin, flavor] of [
      [CommandInstall, '5.8.0', undefined, 'legacy'],
      [CommandUpdate, '6.4.0', undefined, 'legacy'],
      [CommandUpdate, '6.5.0', undefined, 'modern'],
      [CommandInstall, '6.5.1', modern, 'modern'],
      [CommandUpdate, '6.4.0', undefined, 'legacy'],
      [CommandInstall, '6.0.0', legacy, 'legacy']
    ]) {
      if (host === '6.4.0' && !existsSync(path.join(root, 'lib/javascript-worker.js'))) {
        await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(versions[original]))
        await fs.writeFile(path.join(root, 'obsolete.js'), '')
      }
      await new cmd(host, env, registry).run(name, pin)
      const staged = fileURLToPath(new URL(flavor, dist))
      assert.deepEqual(inventory(root), inventory(staged))
      for (const file of inventory(root)) {
        assert.equal(sha256(readFileSync(path.join(root, file))), sha256(readFileSync(path.join(staged, file))), file)
      }
      assert.equal(await fs.readFile(settings, 'utf8'), preferences)
    }
    console.log('IPM local pack, install, upgrade, pin and rollback matched both staged trees')
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

async function replay(filename) {
  const { fixture: commands, disk } = loadCommands(filename)
  const env = { getInkdropDirectory: () => 'fixture' }
  const registry = { getPackageInfo: async () => info }
  const { getLatestCompatibleVersion, createPackFilter } = commands()
  // A later backport may change the listing. A known host must still use semver.
  const backport = { ...versions[legacy], version: '0.1.2' }
  const patched = {
    name, releases: { latest: backport.version }, metadata: backport,
    versions: { ...versions, [backport.version]: backport }
  }
  assert.equal(getLatestCompatibleVersion(patched, '6.4.0'), backport.version)
  assert.equal(getLatestCompatibleVersion(patched, '6.5.0'), modern)
  assert.equal(getLatestCompatibleVersion(patched, null), backport.version)

  for (const [host, expected] of hosts) {
    for (const installed of [undefined, original, legacy, modern]) {
      const { normalizeVersion, CommandInstall, CommandUpdate, CommandGetOutdated } = commands(installed)
      const args = [normalizeVersion(host), env, registry]
      const install = new CommandInstall(...args)
      const update = new CommandUpdate(...args)
      // Stop exactly where the chosen version would enter the write path.
      install.install = update.install = async release => release.version
      const context = `${host}, installed ${installed ?? 'none'}`
      const offers = await new CommandGetOutdated(...args).run()
      assert.deepEqual(offers, installed && expected && semver.gt(expected, installed)
        ? [{ name, version: installed, latestVersion: expected }] : [], context)
      for (const version of [undefined, original, legacy, modern, '0.3.0']) {
        const target = version ?? expected
        const compatible = expected && (target === original || target === expected)
        for (const cmd of [install, update]) {
          const result = cmd.run(name, version)
          const label = `${context}, ${cmd === install ? 'install' : 'update'} ${version ?? 'auto'}`
          if (cmd === update && installed && installed === target) {
            assert.equal(await result, undefined, `${label}: same-version no-op`)
          } else if (compatible) {
            assert.equal(await result, target, label)
          } else {
            await assert.rejects(result, expected ? /not compatible/ : /No compatible version/, label)
          }
        }
      }
    }
  }
  if (built) {
    for (const [flavor, version] of [['legacy', legacy], ['modern', modern]]) {
      const include = createPackFilter(versions[version])
      const root = new URL(`${flavor}/`, dist)
      for (const file of readdirSync(root, { recursive: true })) {
        const relative = file.replaceAll('\\', '/')
        const directory = statSync(new URL(relative, root)).isDirectory()
        assert.ok(include(`./${relative}`, directory), `${flavor}: IPM would omit ${file}`)
      }
    }
  }
  console.log(`IPM 1.2.0 replay: ${hosts.length * 4} simulated installed states`)
  if (disk) await roundTrip(disk)
}

const cached = new URL('../.amp/in/registry/ipm-1.2.0.js', import.meta.url)
if (process.argv[2] || existsSync(cached)) await replay(process.argv[2] ?? cached)
else console.log('Semver checks only. Pass the pinned IPM bundle to replay real commands (docs/registry.md).')
