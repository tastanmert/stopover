import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('version matches across README, manifests and marketplace', () => {
  const { name, version, userConfig, dependencies, engines } = JSON.parse(read('.claude-plugin/plugin.json'))
  const relay = JSON.parse(read('relay/.claude-plugin/plugin.json'))
  const readme = read('README.md')
  assert.equal(name, 'stopover')
  assert.equal(version, '2.0.4')
  assert.equal(relay.name, 'stopover-relay')
  assert.equal(relay.version, version)
  assert.equal(relay.types, './types/index.d.ts')
  assert.deepEqual(dependencies, [relay.name])
  assert.deepEqual(engines, { 'claude-code': '>=2.1.345' })
  assert.deepEqual(relay.engines, engines)
  assert.ok(readme.includes('Claude Code 2.1.345 or later'))
  assert.ok(readme.startsWith('<h1>\n') && readme.includes('</h1>\n\nVersion ' + version + '\n'))
  assert.ok(read('docs/design.md').startsWith('# Stopover ' + version + ' design\n'))
  assert.ok(read('docs/stopover-spec.md').startsWith('# Stopover ' + version + '\n'))
  assert.ok(readme.includes('\n## ' + version + '\n\n- '))
  assert.ok(readme.includes('/plugin install stopover@stopover'))
  assert.deepEqual(JSON.parse(read('.claude-plugin/marketplace.json')), {
    name,
    owner: { name: 'tastanmert', url: 'https://github.com/tastanmert' },
    description: 'Stopover saves a searchable Markdown snapshot before Claude Code compacts a conversation.',
    plugins: [{ name, source: './', version }, { name: relay.name, source: './relay', version }],
  })
  assert.deepEqual(Object.fromEntries(Object.entries(userConfig).map(([key, value]) => [key, value.default])), {
    meter: 'threshold', compactAt: 0, mode: 'manual', handoffCards: false, handoffFile: '', language: 'auto',
  })
  assert.equal(userConfig.mode.description, "Manual leaves compaction to Claude Code or you. Auto also compacts at the alert limit or after a long idle period.")
  assert.deepEqual(userConfig.mode.options, ['manual', 'auto'])
})

test('every result the hooks can write has a row in the outcome table', () => {
  const codes = text => new Set([...text.matchAll(/'((?:skipped|failed|saved|waiting|compacted):[a-z-]+|cleared|compacted)'/g)].map(m => m[1]))
  const table = read('hooks/register.test.tsx').split('const outcomes: ')[1].split('\n}\n')[0]
  const written = codes(read('hooks/register.tsx'))
  written.delete('failed:card') // A prefix that the code compares with.
  assert.deepEqual([...written].filter(code => !codes(table).has(code)), [])
})

test('design doc uses the generic note path and the repo has no personal leftovers', () => {
  const design = read('docs/design.md')
  assert.ok(design.includes('~/.claude/stopover/notes/'))
  const root = new URL('..', import.meta.url).pathname
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  if (!files.includes('docs/stopover-spec.md')) files.push('docs/stopover-spec.md')
  for (const file of files) {
    if (/\.(png|gif)$/.test(file)) continue
    const text = read(file)
    assert.ok(!/\b[e]mber\b/i.test(text), file + ' mentions a private project')
    assert.ok(!/\/Users\//.test(text), file + ' has a personal home path')
  }
})
