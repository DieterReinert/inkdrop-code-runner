import assert from 'node:assert/strict'
import { renameSync } from 'node:fs'
import { join } from 'node:path'

const axes = {
  host: ['6.3.0', '6.4.0', '6.5.0', '6.5.1'], path: ['plain', 'unicode'],
  lang: ['js', 'py'], timeoutMs: [1000, 10000], preserveOutput: [true, false],
  preloadPython: [true, false], blocks: [1, 2], notes: [1, 2],
  outcome: ['success', 'error', 'cancel', 'timeout', 'print', 'missing'],
  size: ['small', 'large'], warm: [true, false]
}

function feasible(row) {
  const { lang, outcome, timeoutMs, preloadPython, warm, size } = row
  if (warm && (lang !== 'py' || ['print', 'missing'].includes(outcome))) return false
  if (outcome === 'timeout' && timeoutMs !== 1000) return false
  if (outcome === 'missing' && (lang !== 'py' || preloadPython)) return false
  return size !== 'large' || !['print', 'missing'].includes(outcome)
}

// Cover tuples of observed factors. Never treat impossible Cartesian cells as
// exercised, or count a generated row as passed before running it on its host.
function tuples(row) {
  const entries = Object.entries(row).map(([k, v]) => `${k}:${v}`)
  const result = [`${row.build}/${row.path}/offline`, `${row.notes}/${row.blocks}/${row.preserveOutput}`,
    `${row.lang}/${row.warm}/${row.outcome}`, `${row.build}/${row.preloadPython}/${row.outcome}`]
  for (const [i, first] of entries.entries()) {
    for (const second of entries.slice(i + 1)) result.push(first + '/' + second)
  }
  return result
}

export function desktopMatrix() {
  let rows = [{}]
  for (const [key, values] of Object.entries(axes)) {
    rows = rows.flatMap(row => values.map(value => ({ ...row, [key]: value })))
  }
  rows = rows.filter(feasible).map(r => ({ ...r, build: r.host.startsWith('6.5.') ? 'modern' : 'legacy',
    os: process.platform, offline: true, mode: r.outcome === 'print' ? 'print' : 'preview',
    initialization: r.outcome === 'missing' ? 'failed' : r.outcome === 'print' ? 'unused' : 'ready' }))
  const remaining = new Set(rows.flatMap(tuples))
  const total = remaining.size
  let seed = 334462
  const selected = []
  while (remaining.size) {
    let best, score = 0
    for (let i = 0; i < 200 || !best; i++) {
      seed = seed * 16807 % 2147483647
      const row = rows[seed % rows.length]
      const hits = tuples(row).filter(key => remaining.has(key)).length
      if (hits > score) { best = row; score = hits }
      if (i === 100000) throw Error('Cannot cover ' + [...remaining].join(', '))
    }
    for (const key of tuples(best)) remaining.delete(key)
    selected.push(best)
  }
  const groups = []
  for (const host of axes.host) for (const path of axes.path) {
    groups.push({ host, path, cases: selected.filter(r => r.host === host && r.path === path) })
  }
  return { groups, verify(passed) {
    assert.equal(passed.length, selected.length)
    const covered = new Set(passed.flatMap(tuples))
    assert.equal(covered.size, total)
    const pairs = [...covered].filter(s => s.includes(':')).length
    console.log(`${process.platform} offline matrix: ${passed.length} of ${rows.length} feasible rows selected and passed; ${pairs} pairs and ${total - pairs} targeted triples covered`)
  } }
}

// disablePackage returns the package, not its asynchronous teardown. Until
// did-deactivate, the host can still have mainActivated set and skip activate.
export async function disablePlugin(page) {
  await page.evaluate(() => new Promise(resolve => {
    const pkg = inkdrop.packages.getActivePackage('code-runner')
    const done = pkg.onDidDeactivate(() => {
      done.dispose()
      resolve()
    })
    inkdrop.packages.disablePackage('code-runner')
  }))
  await page.locator('.code-runner').first().waitFor({ state: 'detached' })
}

export async function verifyCases(page, profile, cases) {
  const dispatch = (name, params) => page.evaluate(([name, params]) => {
    inkdrop.commands.dispatch(document.body, name, params)
  }, [name, params])
  const all = page.locator('.code-runner')
  const block = all.first()
  const run = () => block.getByRole('button', { name: 'Run', exact: true }).click()
  const edit = async body => {
    await dispatch('editor:set-doc', { body })
    await page.waitForFunction(s => inkdrop.store.getState().editingNote?.body === s, body)
  }
  // Let the first activator finish and prove the preview is ready before
  // changing the host's disabled-package setting for the first time.
  await dispatch('core:new-note')
  await page.waitForFunction(() => !!inkdrop.getActiveEditor())
  await edit('```js\n// matrix setup\n```')
  await dispatch('view:show-side-by-side')
  await block.waitFor()
  for (const [index, row] of cases.entries()) {
    console.log('matrix', JSON.stringify(row))
    await disablePlugin(page)
    await page.evaluate(async ({ timeoutMs, preserveOutput, preloadPython }) => {
      for (const [name, value] of Object.entries({ timeoutMs, preserveOutput, preloadPython })) {
        inkdrop.config.set('code-runner.' + name, value)
      }
      await inkdrop.packages.enablePackage('code-runner')
    }, row)
    await page.waitForFunction(() => inkdrop.packages.isPackageActive('code-runner'))
    await block.waitFor()
    const py = row.lang === 'py'
    const marker = `matrix${index}`
    const log = py ? `print('${marker}' * ${row.size === 'large' ? 12000 : 1})` :
      `console.log('${marker}'.repeat(${row.size === 'large' ? 12000 : 1}))`
    let source = py ? '6 * 7' : 'return 42'
    if (row.outcome === 'error') source = py ? 'raise ValueError("sample")' : 'throw Error("sample")'
    if (['timeout', 'cancel'].includes(row.outcome)) source = py ? 'while True: pass' : 'while(true){}'
    const body = '```' + row.lang + '\n' + log + '\n' + source + '\n```' + (row.blocks === 2 ? '\n\n```js\nreturn 9\n```' : '')
    for (let n = 0; n < row.notes; n++) {
      const old = await page.evaluate(() => inkdrop.store.getState().editingNote?._id)
      await dispatch('core:new-note')
      await page.waitForFunction(old => {
        const id = inkdrop.store.getState().editingNote?._id
        return !!inkdrop.getActiveEditor() && !!id && id !== old
      }, old)
      await dispatch('view:show-side-by-side')
      // The editor changes notes before the preview does. Identical fences
      // can otherwise match the old Run button while it is being unmounted.
      await block.waitFor({ state: 'detached' })
      await edit(body)
      await block.filter({ hasText: marker }).waitFor()
      await all.nth(row.blocks - 1).waitFor()
      assert.equal(await all.locator('.code-runner__entry').count(), 0)
    }
    if (row.outcome === 'print') {
      const html = await page.evaluate(async modern => {
        const { exportUtils } = modern ? await import('inkdrop') : require('inkdrop')
        return (await exportUtils.getProcessorForNote(inkdrop.store.getState().editingNote)).stringify({ printMode: true })
      }, row.build === 'modern')
      assert.equal(html.match(/Execution is disabled in print mode/g)?.length, row.blocks)
      continue
    }
    if (row.warm) {
      await edit('```py\nimport sys\nsys.warmed = 19\n19\n```')
      await block.filter({ hasText: 'sys.warmed' }).waitFor()
      await run()
      await block.locator('.code-runner__entry--result').filter({ hasText: '19' }).waitFor()
      await edit(body.replace(log, 'import sys\nassert sys.warmed == 19\n' + log))
      await block.filter({ hasText: marker }).waitFor()
    }
    if (row.outcome === 'missing') {
      const file = join(profile, 'packages/code-runner/lib/pyodide/python_stdlib.zip')
      renameSync(file, file + '.missing')
      try {
        await run()
        await dispatch('core:save-note')
        await page.waitForFunction(() => !inkdrop.store.getState().editor.changed)
        await block.locator('.code-runner__entry--error').filter({ hasText: 'python_stdlib.zip' }).waitFor()
      } finally { renameSync(file + '.missing', file) }
    }
    await run()
    if (row.outcome === 'cancel') {
      await block.locator('.code-runner__entry--log,.code-runner__entry--stdout').waitFor()
      await block.getByRole('button', { name: 'Cancel' }).click()
    }
    const pattern = { error: /sample/, cancel: /cancelled/, timeout: /timed out after 1000/ }[row.outcome]
    const selector = pattern ? '.code-runner__entry--error' : '.code-runner__entry--result'
    await block.locator(selector).filter({ hasText: pattern || /^42$/ }).waitFor()
    assert.equal(await block.getByText('[Output truncated]', { exact: true }).count(), Number(row.size === 'large'))
    if (row.blocks === 2) assert.equal(await all.nth(1).locator('.code-runner__entry').count(), 0)
    // Editor-only mode just hides the DOM. Remove and restore the exact fence
    // to exercise a genuine unmount, not a hidden local React state.
    const currentBody = await page.evaluate(() => inkdrop.store.getState().editingNote.body)
    await edit('Preview remount')
    await block.waitFor({ state: 'detached' })
    await edit(currentBody)
    await block.waitFor()
    assert.equal(await block.locator(selector).count(), Number(row.preserveOutput))
  }
}
