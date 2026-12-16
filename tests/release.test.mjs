import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('version matches across README, manifests and marketplace', () => {
  const { name, version, userConfig, dependencies } = JSON.parse(read('.claude-plugin/plugin.json'))
  const relay = JSON.parse(read('relay/.claude-plugin/plugin.json'))
  const readme = read('README.md')
  assert.equal(name, 'stopover')
  assert.equal(version, '1.0.5')
  assert.equal(relay.name, 'stopover-relay')
  assert.equal(relay.version, version)
  assert.equal(relay.types, './types/index.d.ts')
  assert.deepEqual(dependencies, [relay.name])
  assert.ok(readme.startsWith('# Stopover ' + version + '\n'))
  assert.ok(read('docs/design.md').startsWith('# Stopover ' + version + ' design\n'))
  assert.ok(readme.includes('\n## ' + version + '\n\n- '))
  assert.ok(readme.includes('/plugin install stopover@stopover'))
  assert.deepEqual(JSON.parse(read('.claude-plugin/marketplace.json')), {
    name,
    owner: { name: 'tastanmert', url: 'https://github.com/tastanmert' },
    description: 'Stopover saves and checks a session note before Claude Code compacts or clears a conversation.',
    plugins: [{ name, source: './' }, { name: relay.name, source: './relay' }],
  })
  assert.deepEqual(Object.fromEntries(Object.entries(userConfig).map(([key, value]) => [key, value.default])), {
    mode: 'manual', meter: 'threshold', compactAt: 250000, handoffFile: '', language: 'auto',
  })
})

test('design doc uses the generic note path and the repo has no personal leftovers', () => {
  const design = read('docs/design.md')
  assert.ok(design.includes('~/.claude/stopover/notes/'))
  const root = new URL('..', import.meta.url).pathname
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  for (const file of files) {
    if (file === 'tests/release.test.mjs' || /\.(png|gif)$/.test(file)) continue
    const text = read(file)
    assert.ok(!/\bember\b/i.test(text), file + ' mentions ember')
    assert.ok(!/\/Users\/(?!a\/)/.test(text), file + ' has a personal home path')
  }
})
