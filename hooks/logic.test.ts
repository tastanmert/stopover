import { expect, test } from 'claude-code/testing'
import type { SessionUsage } from 'claude-code'
import { messages } from './i18n'
import { cardHeading, checked, initial, desktopFallback, detectLanguage, verifyCard, cardWindow, changes, foreignParts, previewEdit, sections, HANDOFF_READY, cacheReadRate, maxThreshold, meter, MINUTE, mismatch,
  parseSnapshot, recheckCard, settings, snapshotMarkdown, threshold, toolEvidence, errorSummary, hostHold,
  agentNote, autoAlert, compactPercent, retriesSpent, retryDelay, retryKind, waitsForAnswer } from './logic'

const usage = (tokens: number, minutes = 60): SessionUsage => ({
  startedAt: 0, rateLimits: [], context: { tokens, window: 1000000 },
  promptCache: { ttl: '1h', expiresAt: minutes * MINUTE, isWarm: minutes > 0 },
})

const defaults = settings({})

test('Eski oturum alanları yok sayılır', () => {
  const legacy = { ...initial, cardKey: 'abcd1234', mode: 'auto', automatic: 1, paused: true, gateDisabled: true, idleSince: 100 }
  expect(checked(legacy)).toEqual({ ...initial, cardKeys: ['abcd1234'] })
  expect(checked({ ...legacy, autoNoted: true }).auto).toEqual({ attempts: 1, nextAt: null, last: null })
})

test('Otomatik mod yalnız açıkça seçilince etkinleşir', () => {
  expect(settings({ mode: 'auto' })).toEqual({ ...defaults, mode: 'auto' })
  for (const mode of ['manual', 'unknown', 'AUTO', '']) expect(settings({ mode }).mode).toBe('manual')
})

for (const result of ['saved:note', 'saved:fresh-card']) {
  test('Otomatik notun uzun ve kısa geçmiş etiketleri / ' + result, () => {
    expect(messages.tr.event('auto-note', result)).toBe('otomatik not alındı')
    expect(messages.tr.brief('auto-note', result)).toBe('oto not')
    expect(messages.en.event('auto-note', result)).toBe('note saved automatically')
    expect(messages.en.brief('auto-note', result)).toBe('auto note')
  })
}

test('Otomatik özet geçmişte ayrı gösterilir, hatalar ve iptaller ortak etiketleri kullanır', () => {
  const result = 'compacted:summarizer'
  expect(messages.tr.event('auto-compact', result)).toBe('otomatik not + özet')
  expect(messages.tr.brief('auto-compact', result)).toBe('oto not + özet')
  expect(messages.en.event('auto-compact', result)).toBe('auto note + compact')
  expect(messages.en.brief('auto-compact', result)).toBe('auto note + compact')
  for (const t of [messages.tr, messages.en]) {
    for (const label of [t.event, t.brief]) {
      expect(label('auto-compact', 'failed:card')).toBe(label('manual', 'failed:card'))
      expect(label('auto-compact', 'skipped:edit')).toBe(label('manual', 'skipped:edit'))
    }
  }
})

test('Mod bildirimleri etkin eşiği ve işlemi açıklar', () => {
  expect(messages.tr.autoEnabled('400K')).toBe('Otomatik: bağlam 400K olunca önce not alınır, Claude boşta kalınca sohbet özetlenir.')
  expect(messages.en.autoEnabled('400K')).toBe('Auto: at 400K Stopover saves a note, then compacts once Claude is idle.')
  expect(messages.tr.manualEnabled).toBe('Manuel: not yalnız düğmeyle alınır.')
  expect(messages.en.manualEnabled).toBe('Manual: use the buttons to save a note.')
})

test('1M pencerede motor özetinden önce 40K pay bırakılır', () => {
  const u = usage(0)
  const engine = { window: 1000000, engineAt: 367000 }
  for (const compactAt of [400000, 600000]) {
    expect(threshold(u, settings({ compactAt }), engine)).toBe(327000)
  }
  expect(threshold(u, settings({ compactAt: 600000 }), { window: 1000000 })).toBe(600000)
  expect(threshold(u, settings({ compactAt: 150000 }), engine)).toBe(150000)
})

test('Panelin üst sınırı kayıtlı eşikten bağımsızdır', () => {
  const u = usage(0)
  expect(maxThreshold(u)).toBe(600000)
  expect(maxThreshold(u, { window: 400001, engineAt: 367000 })).toBe(327000)
  expect(maxThreshold(u, { window: 1000000, engineAt: 367000 })).toBe(327000)
})

test('Ayar varsayılanları ve dil seçimi', () => {
  expect(defaults).toEqual({ meter: 'threshold', mode: 'manual', handoffCards: false, compactAt: 0, autoThreshold: true, language: 'auto', handoffFile: '' })
  const config = { meter: 'always', mode: 'auto', handoffCards: true, compactAt: 125000, language: 'tr', handoffFile: '/work/note.md' }
  expect(settings(config)).toEqual({ ...config, autoThreshold: false })
  expect(settings({ compactAt: -1, language: 'fr', handoffFile: 'test' })).toEqual({ ...settings({ compactAt: 250000 }), invalidHandoffFile: true })
  for (const v of ['tr', 'TR', 'Turkish', 'TURKISH', 'TÜRKÇE', ' Türkçe ']) expect(detectLanguage(v)).toBe('tr')
  for (const v of ['en', 'unknown', null, 1]) expect(detectLanguage(v)).toBe('en')
})

test('Bilinmeyen meter ayarı threshold olur', () => {
  expect(settings({ meter: 'off' }).meter).toBe('threshold')
})

test('Not yolu mutlak olmalı veya ev dizininden başlamalı', () => {
  for (const handoffFile of ['~', '~/notes/x.md', '~\\notes\\x.md', 'C:\\Users\\a\\note.md', 'C:/home/test/note.md', '\\\\server\\share\\n.md']) {
    expect(settings({ handoffFile }).handoffFile).toBe(handoffFile)
  }
  for (const handoffFile of ['~user/x.md', 'notes/x.md', '', '  ', 42, null]) {
    expect(settings({ handoffFile } as Parameters<typeof settings>[0]).handoffFile).toBe('')
  }
})

test('Sıfır otomatik eşiği seçer, elle eşik pozitif ve güvenli tam sayıdır', () => {
  for (const compactAt of [0, '0']) expect(settings({ compactAt })).toEqual(defaults)
  for (const compactAt of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '9007199254740992', '1.5', '12abc']) {
    expect(settings({ compactAt }).compactAt).toBe(250000)
  }
  expect(settings({ compactAt: '250000' }).compactAt).toBe(250000)
  expect(settings({ compactAt: '125000' }).compactAt).toBe(125000)
})

test('Pencere sıfırsa veya yoksa yapılandırılan eşik geçerli', () => {
  const config = settings({ compactAt: 125000 })
  const u = usage(125000)
  u.context.window = 0
  for (const missing of [false, true]) {
    if (missing) Reflect.deleteProperty(u.context, 'window')
    expect(threshold(u, config)).toBe(125000)
    expect(meter(u, config, 'tr').row).toContain('/ 125K')
  }
})

test('Motor özetinden önce kart için 40K kalır', () => {
  const u = usage(220000)
  const engine = { window: 400000, engineAt: 260000 }
  expect(threshold(u, defaults, engine)).toBe(220000)
  expect(meter(u, defaults, 'tr', engine).row).toContain('/ 220K')
})

test('Şerit yalnız etkin eşiğe bağlıdır', () => {
  for (const left of [0, 12]) {
    expect(meter(usage(249999, left), settings({ compactAt: 250000 }), 'tr').row).toBeNull()
    expect(meter(usage(312000, left), settings({ compactAt: 250000 }), 'tr').row).toBe('Bağlam 312K / 250K · uyarı sınırı geçildi')
  }
})

for (const window of [200000, 400000, 1000000]) {
  for (const engineAt of [undefined, window - 33000, 90000]) {
    test('Etkin eşik ve taban / ' + window + ' / ' + engineAt, () => {
      for (const compactAt of [150000, 250000, 400000, 600000]) {
        const expected = Math.max(60000, Math.min(compactAt, engineAt ? engineAt - 40000 : window * 0.6))
        expect(threshold(usage(0), settings({ compactAt }), { window, engineAt })).toBe(expected)
        expect(threshold(usage(0), settings({ compactAt }), { window, engineAt }, 85000)).toBe(Math.max(125000, expected))
      }
    })
  }
}

test('Başlık işareti yanıtın sonunda olmayabilir', () => {
  for (const answer of ['`STOPOVER-CARD: ## A`\n\n`STOPOVER-CARD-READY`  ',
    '```md\nSTOPOVER-CARD: ## A   \nSTOPOVER-CARD-READY\n```\nTamam.',
    'STOPOVER-CARD: `## A`\r\nSTOPOVER-CARD-READY. Ek cümle.']) {
    expect(cardHeading(answer)).toBe('## A')
  }
  expect(cardHeading('STOPOVER-CARD: ## A\nSTOPOVER-HANDOFF-READY', HANDOFF_READY)).toBe('## A')
  expect(cardHeading('Kaydedildi.')).toBeUndefined()
})

test('Yüzde 25 dahil, daha büyük sapma kayda girer', () => {
  expect(mismatch('300k 0.5 M', 400000)).toBe(false)
  expect(mismatch('299.9 K', 400000)).toBe(true)
  expect(mismatch('0.501m', 400000)).toBe(true)
})

test('Araç sonucuyla aynı kayıttaki kullanıcı metni korunur, sonuç ve meta içerik atılır', () => {
  const user = (content: unknown, isMeta = false) => ({ type: 'user', isMeta, message: { content } })
  const tool = (name: string, input: unknown) => ({ type: 'tool_use', name, input })
  const text = (text: string) => ({ type: 'text', text })
  const rows = [
    user('  İlk\nmesaj  '), user([text('ikinci'), text('satır')]), user('meta', true),
    user([text('ek istek'), { type: 'tool_result', content: 'çıktı' }]), user('Stopover: bakım'),
    { type: 'attachment', message: { content: 'dosya' } },
    { type: 'assistant', message: { content: 'eski' } },
    { type: 'assistant', message: { content: [
      text('son'), tool('Write', { file_path: '/a', content: 'dosya' }), tool('Edit', { file_path: '/b' }),
      tool('MultiEdit', { file_path: '/a' }), tool('NotebookEdit', { notebook_path: '/c' }),
      tool('Read', { file_path: '/d' }), tool('TodoWrite', { todos: [{ content: 'önce', status: 'completed' }] }),
      tool('Bash', { command: 'pwd', description: 'dizin' }),
    ] } },
    { type: 'assistant', message: { content: [tool('TodoWrite', { todos: [
      { content: 'test', status: 'in_progress' }, { content: 'yaz', status: 'pending' },
    ] })] } },
  ]
  const parsed = parseSnapshot('kesik"}\n' + rows.map(row => JSON.stringify(row)).join('\n'))
  expect(parsed).toEqual({ humans: ['  İlk\nmesaj  ', 'ikinci\nsatır', 'ek istek'], files: ['/b', '/a', '/c'], commands: ['pwd'],
    todos: ['[in_progress] test', '[pending] yaz'], assistant: 'son' })
})

test('Görüntü son kayıtları ve Markdown sınırlarını korur', () => {
  const lines = []
  for (let i = 0; i < 45; i++) {
    lines.push(JSON.stringify({ type: 'user', message: { content: String(i) + 'a'.repeat(2100) } }),
      JSON.stringify({ type: 'assistant', message: { content: [
        { type: 'tool_use', name: 'Write', input: { file_path: '/' + i } },
        { type: 'tool_use', name: 'Bash', input: { command: String(i) + 'x'.repeat(2100) } },
      ] } }))
  }
  lines.push(JSON.stringify({ type: 'assistant', message: { content: 'y'.repeat(1600) + 'son' } }))
  const tail = lines.join('\n')
  const result = parseSnapshot(tail)
  expect(result.humans).toHaveLength(32)
  expect(result.humans[0]).toBe('13' + 'a'.repeat(2100))
  expect(result.files).toHaveLength(40)
  expect(result.files[0]).toBe('/5')
  expect(result.commands).toHaveLength(15)
  expect(result.commands[0]).toHaveLength(2000)
  expect(result.commands[0]?.slice(0, 2)).toBe('30')
  const marker = '[truncated, full text in transcript]'
  expect(result.commands[0]?.endsWith(marker)).toBe(true)
  expect(result.assistant).toBe('y'.repeat(1600) + 'son')
  const text = snapshotMarkdown(tail)
  expect(text.length <= 64000).toBe(true)
  expect(text).toContain(marker)
  expect(text).toContain('/44')
  expect(text).toContain('son')
})

test('Masaüstünde bilinen hata durum bilgisi yoksa da yeter, meşgulse yetmez', () => {
  const error = Error('compaction here runs inside a turn')
  expect(desktopFallback(undefined, error)).toBe(true)
  expect(desktopFallback(undefined, Error('other'))).toBe(false)
  expect(desktopFallback('busy', error)).toBe(false)
  expect(desktopFallback('waiting', error)).toBe(false)
  expect(desktopFallback('idle', Error('other'))).toBe(false)
})

test('Görüntü altı insan kaynağını alır', () => {
  const sources = ['composer', 'human', 'bridge', 'sdk', 'unclassified', 'slack-ping']
  const tail = [...sources, 'plugin', 'task-notification'].map(kind =>
    JSON.stringify({ type: 'user', origin: { kind }, message: { content: kind } })).join('\n')
  expect(parseSnapshot(tail).humans).toEqual(sources)
})

test('Anlık görüntü yalnız insan mesajlarını alır ve masaüstü görev listesini okur', () => {
  const row = (o: object) => JSON.stringify(o)
  const tail = [
    row({ type: 'user', origin: { kind: 'human' }, message: { content: 'gerçek istek' } }),
    row({ type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>x</task-notification>' } }),
    row({ type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'Another Claude session sent a message: y' } }),
    row({ type: 'user', message: { content: '<task-notification>eski biçim</task-notification>' } }),
    row({ type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { content: 'alt ajan' } }),
    planRow({ items: [{ content: 'Adım bir', status: 'in_progress' }] }),
    planRow({ advance: true }),
  ].join('\n')
  const s = parseSnapshot(tail)
  expect(s.humans).toEqual(['gerçek istek'])
  expect(s.todos).toEqual(['[completed] Adım bir'])
})

const userRow = (content: string) => JSON.stringify({ type: 'user', message: { content } })
const assistantRow = (...content: object[]) => JSON.stringify({ type: 'assistant', message: { content } })
const toolUse = (name: string, input: object) => ({ type: 'tool_use', name, input })
const toolResult = (id: string, is_error = false, content = '') => JSON.stringify({
  type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content }] },
})
const taskRows = (id: string, name: string, input: object, error = false, result = '') =>
  assistantRow({ ...toolUse(name, input), id }) + '\n' + toolResult(id, error, result)
const planRow = (input: object) => taskRows('plan', 'mcp__ccd_turn__update_plan', input)

test('Masaüstü görevleri tam liste geldikten sonra sırayla ilerler', () => {
  const items = ['A', 'B', 'C'].map((content, i) => ({ content, status: i ? 'pending' : 'in_progress' }))
  const advance = planRow({ advance: true })
  expect(parseSnapshot(advance).todos).toEqual([])
  expect(parseSnapshot([planRow({ items }), advance, advance].join('\n')).todos)
    .toEqual(['[completed] A', '[completed] B', '[in_progress] C'])
  const extended = [...items, { content: 'D', status: 'pending' }, { content: 'E', status: 'pending' }]
  expect(parseSnapshot(planRow({ items: extended, done: [2, 0, 8], start: 4, advance: true })).todos)
    .toEqual(['[completed] A', '[completed] B', '[pending] C', '[completed] D', '[in_progress] E'])
  expect(parseSnapshot(planRow({ items, done: [2], start: 2 })).todos)
    .toEqual(['[completed] A', '[in_progress] B', '[pending] C'])
})

test('Görüntü son isteğe öncelik verir, açık görevleri ve çok satırlı komutları korur', () => {
  const text = snapshotMarkdown([userRow('ilk'), userRow('ikinci'), userRow('son'),
    planRow({ items: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }] }),
    assistantRow({ type: 'text', text: 'yanıt' }, toolUse('Edit', { file_path: '/a' }), toolUse('Edit', { file_path: '/b' }),
      toolUse('Bash', { command: 'pwd' }), toolUse('Bash', { command: 'bir\r\niki\nüç' }))].join('\n'))
  expect(text).toBe(['## Latest user message\nson', '## Open tasks\n[pending] B',
    '## Last assistant reply\nyanıt', '## Earlier user messages (newest first)\nikinci\n\nilk',
    '## Files edited (newest first)\n/b\n/a', '## Bash commands (newest first)\n- bir\r\niki\nüç\n- pwd'].join('\n\n') + '\n')
  expect(snapshotMarkdown(userRow('tek'))).toBe('## Latest user message\ntek\n')
})

test('Dosya adı olmadan yapıştırılan gizli atamaların değeri bütünüyle maskelenir', () => {
  const fields = ['CONFIG_VALUE=', 'export AD=', '  export myTokenValue = ', 'client_secret=',
    'apiKeyId: ', 'db.password.current: ', 'passwd_hash: ', 'userPwd: ', '  authHeader: ',
    'credentials: ', 'Authorization: ']
  const normal = 'x = 5\nconst a = b\nconfig: normal\nX == 5'
  const input = fields.map(key => key + 'demo marker phrase').join('\r\n') +
    '\nAPP_NAME="demo \\"marker\\" phrase"\nsecretValue=\'demo\nmarker phrase\'\nAuthorization: Bearer demo\n' + normal
  expect(parseSnapshot(userRow(input)).humans).toEqual([fields.map(key => key + '[redacted]').join('\r\n') +
    '\nAPP_NAME=[redacted]\nsecretValue=[redacted]\nAuthorization: [redacted]\n' + normal])
})

test('Görüntü gizli bilgi biçimlerini maskeler, normal metni korur', () => {
  const token = 'a'.repeat(20)
  for (const secret of ['sk-' + token, 'sk-ant-0123456789', 'github_pat_' + token,
    ...[...'pousr'].map(c => 'gh' + c + '_' + token), ...[...'abprs'].map(c => 'xox' + c + '-12345-6789'),
    'AKIA' + 'A'.repeat(16), 'eyJabcdefgh.abcdefgh.abcdefgh',
    'sk_live_' + token, 'rk_test_' + token, 'whsec_' + token, 'sbp_' + 'a1'.repeat(20), 'sb_secret_' + token,
    'npm_' + 'A'.repeat(36), 'hf_' + 'A'.repeat(34), 'ya29.' + token, 'SG.' + token + '.' + token, 'xapp-1-A0-123456789',
    '123456789:AA' + 'b'.repeat(33), 'https://hooks.slack.com/services/T000/B000/' + token,
    'https://discord.com/api/webhooks/1234567890/' + token,
    '-----BEGIN RSA PRIVATE KEY-----\nörnek\n-----END RSA PRIVATE KEY-----']) {
    expect(snapshotMarkdown(userRow('ön ' + secret + ' son'))).toBe('## Latest user message\nön [redacted] son\n')
  }
  expect(snapshotMarkdown(userRow('Bearer aBcD1234+./~=-'))).toContain('Bearer [redacted]')
  for (const key of ['MY_API_KEY', 'Key', 'auth_token', 'Secret', 'password', 'PaSsWd', 'pwd']) {
    expect(snapshotMarkdown(userRow('ön ' + key + '=abc123 ' + key + ': "iki kelime" son')))
      .toContain(key + '=[redacted] ' + key + ': [redacted] son')
  }
  const normal = 'stopover-compact skip /work/mod/hooks/logic.ts risk-assessment-template-file task-' + token
  expect(snapshotMarkdown(userRow(normal))).toBe('## Latest user message\n' + normal + '\n')
})

test('Maskeleme normal metni ve Slack adresinden sonraki yolu korur', () => {
  const normal = '916384625b81b8f950dd9e1506ada969d82d15b7 20:11 12:34:56 host:port localhost:8080 12345678:AAörnek xapp-configuration https://hooks.slack.com/services/docs'
  const url = 'https://hooks.slack.com/services/T000/B000/' + 'b'.repeat(24)
  expect(parseSnapshot(userRow(normal + ' ' + url + '/docs son')).humans).toEqual([normal + ' [redacted]/docs son'])
})

test('Telegram bot kimliği 6 ile 10 hane olabilir, anahtar AA ile başlamak zorunda kalmaz', () => {
  const key = 'Z-_' + '8'.repeat(32)
  for (const id of ['123456', '1234567', '1234567890']) {
    const token = id + ':' + key
    expect(parseSnapshot(userRow(token + ' /bot' + token + '/getMe')).humans).toEqual(['[redacted] /bot[redacted]/getMe'])
  }
  const normal = '12345:' + key + ' 12345678901:' + key + ' 123456:' + key.slice(1) + ' 123456:' + key + 'a'
  expect(parseSnapshot(userRow(normal)).humans).toEqual([normal])
})

test('Slack ve GovSlack yalnız webhook biçimindeki yolları maskeler', () => {
  for (const domain of ['slack.com', 'slack-gov.com']) {
    const base = 'https://hooks.' + domain + '/services/'
    const normal = base + 'docs/setup/help ' + base + 'T1/Btest/docs ' + base + 'T1/C1/docs'
    const hook = base + 'T4ABC/B1234/' + 'Ab9'.repeat(8)
    expect(parseSnapshot(userRow(normal + ' ' + hook + '/docs')).humans).toEqual([normal + ' [redacted]/docs'])
  }
})

test('Telegram API adresindeki bot anahtarı da maskelenir', () => {
  const url = 'https://api.telegram.org/bot123456789:AA' + 'b'.repeat(33) + '/getMe'
  expect(parseSnapshot(userRow(url)).humans).toEqual(['https://api.telegram.org/bot[redacted]/getMe'])
})

test('Bütün bölümlerde maskeleme mesaj ve komut sınırlarından önce yapılır', () => {
  const secret = 'sk-' + 's'.repeat(24)
  const text = snapshotMarkdown([userRow(secret), userRow('a'.repeat(1989) + ' ' + secret),
    planRow({ items: [{ content: secret, status: 'pending' }] }),
    assistantRow({ type: 'text', text: secret + ' ' + 'a'.repeat(1489) }, toolUse('Write', { file_path: '/' + secret }),
      toolUse('Bash', { command: 'b'.repeat(289) + ' ' + secret }))].join('\n'))
  expect(text).not.toContain('sss')
  expect(text.split('[redacted]')).toHaveLength(7)
})

function observe(before: string, after: string, keys = ['abcd1234']) {
  const window = cardWindow(new Set(sections(before).map(p => p.key)), keys, before, after)
  return { ...window, ...verifyCard(after, [...keys, ...window.observed.map(p => p.key)], window.observed) }
}

test('Kart sona, başa veya araya boş satırla eklenebilir', () => {
  const before = '## B\nbir\n\n## C\niki\n'
  const card = '## A · demo\nyeni'
  for (const after of [before + '\n' + card + '\n', card + '\n\n' + before,
    '## B  \r\nbir\t\r\n\r\n \r\n' + card + '\n\n## C\niki\n']) {
    const result = observe(before, after)
    expect(result.others).toEqual([])
    expect(result.section?.block).toBe(card)
  }
})

test('BOM, YAML, kod çitleri, CRLF, son boşluk ve aynı anahtarlı kardeş bölüm', () => {
  const before = '\uFEFF---\n## YAML\nupdated: 1\n---\n## X · demo  \neski\n```md\n## örnek\n```\n## Y · demo\nKoru\n## Önceki oturumlar\nKoru'
  const after = before.replace('updated: 1', 'updated: 2').replace('eski', 'yeni').replace(/\n/g, '\r\n')
  const result = observe(before, after, ['demo'])
  expect(result.section?.block).toBe('## X · demo  \r\nyeni\r\n```md\r\n## örnek\r\n```')
  expect(result.others).toEqual(['(intro)'])
  expect(sections(after).map(p => p.heading)).toEqual(['', '## X · demo', '## Y · demo', '## Önceki oturumlar'])
  expect(observe(before, after).tier).toBe('snapshot')
})

test('2 MiB notta son bölüm korunur', () => {
  const before = '## A · abcd1234\neski\n## B\n' + 'abcdefghijklmno\n'.repeat(131072)
  const result = observe(before, before.replace('eski', 'yeni'))
  expect(result.section?.block).toBe('## A · abcd1234\nyeni')
  expect(result.others).toEqual([])
})

const ownHeading = '## 2026-12-16 12:00 · A · abcd1234'
const ownCard = ownHeading + '\nA2\n'
const peerCard = '## 2026-12-16 11:00 · B · 44f2bcda\nB1\n'
const intro = '---\nupdated: 2026-12-16\n---\n# Not\nGiriş\n\n'
const history = '## Önceki oturumlar\nKoru'

for (const source of ['id', 'küme', 'yeni', 'araç', 'kanıtsız']) {
  for (const edit of ['korundu', 'saat', 'anahtar', 'ayraç yok']) {
    test('Sahiplik / ' + source + ' / ' + edit, () => {
      const key = source === 'id' ? 'abcd1234' : 'cd66ff27'
      const original = '## 12:00 · Proje · ' + key + '\nEski'
      const before = source === 'yeni' ? '' : original
      const keys = ['abcd1234']
      if (source === 'küme') keys.push(key)
      if (source === 'araç') keys.push(...changes('', original).addedOrEdited.map(p => p.key))
      const heading = edit === 'ayraç yok' ? '## Proje' : edit === 'anahtar' ? '## 12:00 · Proje · yeni'
        : '## ' + (edit === 'saat' ? '12:01' : '12:00') + ' · Proje · ' + key
      const result = observe(before, heading + '\nYeni', keys)
      const valid = edit !== 'ayraç yok' && source !== 'kanıtsız'
      expect(result.tier).toBe(valid ? 'verified' : 'snapshot')
      expect(result.section?.block).toBe(valid ? heading + '\nYeni' : undefined)
    })
  }
}

test('İki araçta gövde ve saat düzeltmesi, işaretsiz seçim ve başlık ipucu', () => {
  const before = ownCard + peerCard
  const keys = ['abcd1234', '44f2bcda']
  const middle = before.replace('A2', 'A3')
  const after = middle.replace('12:00', '12:01').replace('B1', 'B2')
  const observed = [...observe(before, middle, keys).observed, ...observe(middle, after, keys).observed]
  expect(verifyCard(after, keys, observed).section?.body).toBe('B2')
  expect(verifyCard(after, keys, observed, ownHeading.replace('12:00', '12:01') + '  ').section?.body).toBe('A3')
  expect(verifyCard('', keys, observed).tier).toBe('snapshot')
  expect(verifyCard(ownCard, keys, []).tier).toBe('previous')
  expect(verifyCard(ownHeading + '\n ', keys, []).tier).toBe('snapshot')
})

test('Komşu bölümün anahtarı, gövdesi ve arşive taşınması', () => {
  for (const neighbor of [peerCard, '## Arşiv · abcdefgh\nKoru\n', history, '# Ek\nKoru\n']) {
    const before = intro + ownCard + neighbor
    for (const other of ['', neighbor.replace(/B1|Koru/, 'Yeni')]) {
      const after = intro + ownCard.replace('A2', 'A3') + other
      expect(foreignParts(before, after, ['abcd1234'])).toEqual([neighbor.split('\n')[0]])
      const result = observe(before, after)
      expect(result.others).toContain(neighbor.split('\n')[0])
      expect(result.section?.body).toBe('A3')
    }
  }
  expect(foreignParts(intro, intro.replace('Giriş', 'Yeni'), [])).toEqual(['# Not'])
  expect(foreignParts(ownCard, ownCard + peerCard, ['abcd1234'])).toEqual([])
  expect(observe(ownCard + peerCard, peerCard + ownCard).others).toEqual([])
  expect(observe(ownCard, ownCard + '## Önceki oturumlar\nKoru').others).toEqual(['## Önceki oturumlar'])
})

test('Edit, MultiEdit ve Write sonucu önceden hesaplanır', () => {
  const edit = { old_string: 'bir', new_string: '$&', replace_all: true }
  expect(previewEdit('bir bir', 'Edit', edit)).toBe('$& $&')
  expect(previewEdit('bir', 'MultiEdit', { edits: [edit, { old_string: '$&', new_string: 'iki' }] })).toBe('iki')
  expect(previewEdit('bir', 'Write', { content: 'iki' })).toBe('iki')
  expect(previewEdit('iki', 'Edit', edit)).toBeUndefined()
  expect(previewEdit('bir', 'NotebookEdit', edit)).toBeUndefined()
})

test('Edit önizlemesi kıvrık tırnakları ve CRLF satırlarını eşleştirir', () => {
  const from = `A'nın "notu"`
  const edit = { old_string: from + '\nBitti', new_string: from + '\nYeni\nSatır' }
  const before = 'Başlık\r\nA’nın „notu‟\r\nBitti\r\nSon'
  expect(previewEdit(before, 'Edit', edit)).toBe(`Başlık\r\n${from}\r\nYeni\r\nSatır\r\nSon`)
  expect(previewEdit('‘A’ ‚B‛ “C” „D‟', 'Edit', {
    old_string: `'A' 'B' "C" "D"`, new_string: 'Yeni',
  })).toBe('Yeni')
})

test('Edit önizlemesi belirsiz normalleştirmeyi reddeder ve birebir eşleşmeyi önce dener', () => {
  const edit = { old_string: `A'nın`, new_string: 'Yeni' }
  expect(previewEdit('A’nın A‚nın', 'Edit', edit)).toBeUndefined()
  expect(previewEdit('A’nın A‚nın', 'Edit', { ...edit, replace_all: true })).toBe('Yeni Yeni')
  expect(previewEdit(`A’nın A'nın`, 'Edit', edit)).toBe('A’nın Yeni')
  expect(previewEdit('a\r\na\r\na', 'Edit', { old_string: 'a\na', new_string: 'b' })).toBeUndefined()
})

test('MultiEdit kanıtı son beklenen blokla sınırlıdır, aynı başlık farklı gövdeyi kanıtlamaz', () => {
  const expected = previewEdit(intro, 'MultiEdit', { edits: [
    { old_string: 'Giriş', new_string: 'Giriş\n' + ownCard }, { old_string: 'A2', new_string: 'A3' },
  ] })!
  expect(expected).toContain('A3')
  for (const body of ['A2', 'A3', 'A4']) {
    const post = expected.replace('A3', body) + peerCard
    const accepts = toolEvidence(intro, post, { expected })
    const { observed } = cardWindow(new Set(), [], intro, post, accepts)
    expect(observed.map(p => p.body)).toEqual(body === 'A3' ? ['A3'] : [])
    expect(verifyCard(post, [], observed, ownHeading).tier).toBe(body === 'A3' ? 'verified' : 'snapshot')
  }
})

test('Belirsiz Bash eklemelerinde ipucu yalnız tek bir bölümü seçebilir', () => {
  const after = ownCard + ownCard.replace('A2', 'A3') + peerCard
  const accepts = toolEvidence('', after, { command: 'note-edit abcd1234 44f2bcda' })
  const { observed } = cardWindow(new Set(), [], '', after, accepts)
  expect(verifyCard(after, [], observed).tier).toBe('snapshot')
  expect(verifyCard(after, [], observed, ownHeading).tier).toBe('snapshot')
  expect(verifyCard(after, [], observed, peerCard.split('\n')[0]).section?.body).toBe('B1')
})

test('Son okumada yalnız doğrulanan kart korunmalı', () => {
  const before = intro + ownCard + peerCard
  const after = before.replace('B1', 'B2').replace(ownHeading, ownHeading + '  \r')
  const block = ownCard.trimEnd()
  expect(recheckCard(after, block)).toBeUndefined()
  expect(recheckCard(after.replace('A2', 'A3'), block)).toBe('failed:card')
  expect(recheckCard(after.replace('Giriş', 'Yeni'), block)).toBeUndefined()
  expect(recheckCard(intro + peerCard, block)).toBe('failed:card')
})

test('Karttan sonraki # Ek korunur, alt başlık karta dahildir', () => {
  const before = ownCard + '# Ek\nkoru'
  const updated = ownCard + '### Ayrıntı\nbilgi'
  expect(observe(before, updated).others).toEqual(['# Ek'])
  expect(observe(before, updated + '\n# Ek\nkoru').section?.block).toBe(updated)
})

test('Composer isteği korunur, özet satırları elenir', () => {
  const row = (content: string, isCompactSummary = false) => JSON.stringify({
    type: 'user', origin: { kind: 'composer' }, isCompactSummary, message: { content: [{ type: 'text', text: content }] },
  })
  const tail = [row('Stopover: istek'), row('özet', true), userRow('This session is being continued from a previous conversation that ran out of context. Summary: ...')].join('\n')
  expect(parseSnapshot(tail).humans).toEqual(['Stopover: istek'])
})

test('64 bin karakter içinde son 20 bin karakterlik istek tam kalır', () => {
  const latest = 'a'.repeat(19997) + 'son'
  const earlier = Array.from({ length: 7 }, (_, i) => userRow(String(i) + 'b'.repeat(9000)))
  const tail = [...earlier, userRow(latest), planRow({ items: [{ content: 'görev', status: 'pending' }] })].join('\n')
  const text = snapshotMarkdown(tail)
  expect(text.length <= 64000).toBe(true)
  expect(text).toContain(latest)
  expect(text).toContain('6bbb')
  expect(text).not.toContain('0bbb')
  expect(text).toContain('görev')
  const clipped = parseSnapshot(userRow(latest + 'x')).humans[0]!
  expect(clipped).toHaveLength(20000)
  expect(clipped.endsWith('[truncated, full text in transcript]')).toBe(true)
})

test('TaskCreate, TaskUpdate ve update_plan görevleri birlikte saklanır', () => {
  const tail = [
    taskRows('u1', 'TaskCreate', { subject: 'A' }, false, 'Task #7 created successfully'),
    taskRows('u2', 'TaskUpdate', { taskId: '7', status: 'completed', subject: 'B' }),
    taskRows('u3', 'TaskCreate', { subject: 'C' }),
    taskRows('u4', 'TaskUpdate', { taskId: '8', status: 'in_progress' }),
    taskRows('u5', 'update_plan', { plan: [{ step: 'D', status: 'pending' }] }),
  ].join('\n')
  expect(parseSnapshot(tail).todos).toEqual(['[pending] D', '[completed] B', '[in_progress] C'])
})

test('Reddedilen TaskUpdate silmesi görevi korur', () => {
  const tail = [
    taskRows('u1', 'TaskCreate', { subject: 'A', taskId: '7' }),
    taskRows('u2', 'TaskUpdate', { taskId: '7', status: 'deleted' }, true),
    taskRows('u3', 'TaskCreate', { subject: 'B' }, true),
    planRow({ items: [{ content: 'C', status: 'in_progress' }] }),
    taskRows('u4', 'update_plan', { advance: true }, true),
    assistantRow({ ...toolUse('TaskUpdate', { taskId: '7', status: 'completed' }), id: 'u5' }),
    toolResult('other'),
  ].join('\n')
  expect(parseSnapshot(tail).todos).toEqual(['[in_progress] C', '[pending] A'])
})

test('Sonraki satırdaki JSON parolası maskelenir', () => {
  expect(snapshotMarkdown(userRow('{"password":\r\n  "iki kelime","ok":1}')))
    .toContain('{"password":\r\n  [redacted],"ok":1}')
})

test('JSON parola ve anahtar değerleri boşluksuz da maskelenir', () => {
  const text = snapshotMarkdown(userRow('{"password":"x","api_key": "y","token":"a\\"b","ok":"koru"}'))
  expect(text).toContain('{"password":[redacted],"api_key": [redacted],"token":[redacted],"ok":"koru"}')
})

test('Saat değişimi yalnız kayıtlı anahtar için geçerli', () => {
  const before = '## 12:10 · demo\neski\n## Other\nkoru'
  const after = before.replace('12:10', '12:20')
  expect(observe(before, after, ['demo']).tier).toBe('verified')
  expect(observe(before, after).tier).toBe('snapshot')
  expect(changes(before, after).addedOrEdited).toEqual([])
})

test('Cache okuma oranını model sürümü belirler', () => {
  for (const name of ['claude-fable-5-1', 'Fable 5.2', 'mythos-5-2', 'Mythos 5.1']) expect(cacheReadRate(name)).toBe(0.025)
  for (const name of ['claude-opus-5-5[1m]', 'Sonnet 5.5']) expect(cacheReadRate(name)).toBe(0.05)
  for (const name of ['Fable 5', 'mythos-5-11', 'opus-4-8', 'haiku-5-5', '']) expect(cacheReadRate(name)).toBe(0.1)
})

// revised_threshold in stopover_sim.py, converted from thousands to tokens.
for (const [model, ttl, base, gain, calls, window, expected] of [
  ['claude-opus-5-5', '1h', 70000, 22000, 10, 1000000, 153004.39032701417],
  ['Opus 4.8', '5m', 70000, 11000, 10, 1000000, 125000],
  ['Fable 5.2', '1h', 70000, 30000, 10, 1000000, 166281.37184368825],
  ['Haiku 5.5', '5m', 30000, 0, 0, 1000000, 85000],
  ['claude-haiku-5-5', '1h', 70000, 0, 0, 1000000, 95000],
  ['Haiku 5.5', '5m', 150000, 0, 0, 1000000, 214704.40904960586],
  ['Opus 5.5', '1h', 150000, 0, 0, 200000, Infinity],
] as const) {
  test('Simülasyon eşiği / ' + model + ' / ' + ttl + ' / ' + base, () => {
    const u = usage(base + gain)
    u.promptCache!.ttl = ttl
    const result = threshold(u, defaults, { model, window, engineAt: window - 33000 }, 0,
      { ...initial, firstContext: base, contextCalls: calls })
    if (expected === Infinity) expect(result).toBe(Infinity)
    else expect(Math.abs(result - expected)).toBeLessThan(0.00001)
  })
}

test('Özet sonrası ölçüm, sınırlar ve bilinmeyen süre', () => {
  const state = { ...initial, firstContext: 50000, compactContext: 160000, contextCalls: 3 }
  const u = usage(166600)
  delete u.promptCache
  expect(Math.abs(threshold(u, defaults, undefined, 0, state) - 253301.82618379325)).toBeLessThan(0.00001)
  expect(threshold(u, defaults, undefined, 300000, state)).toBe(340000)
  expect(threshold(u, defaults, undefined, 0, { ...state, pendingLimit: 500000 })).toBe(500000)
  expect(threshold(usage(900000), defaults)).toBe(500000)
  expect(threshold(u, settings({ compactAt: 600000 }), undefined, 0, state)).toBe(600000)
})

test('Yalnız açık kart tercihi not yazmayı etkinleştirir', () => {
  for (const handoffCards of [false, 'false', 'true', 1]) expect(settings({ handoffCards }).handoffCards).toBe(false)
  expect(settings({ handoffCards: true }).mode).toBe('manual')
  expect(settings({ mode: 'auto', handoffFile: '/work/note.md' }).handoffCards).toBe(false)
})

test('Görüntü göreli yolları işlem dizininden çözer, eski mesajın boşluklarını korur', () => {
  const request = '  ilk\n' + 'ö'.repeat(3100) + '  '
  const text = snapshotMarkdown([userRow(request), userRow('son'),
    JSON.stringify({ cwd: '/tmp/work/sub', type: 'assistant', message: { content: [
      toolUse('Edit', { file_path: '../src/./file.ts' }), toolUse('Write', { file_path: '/other/file.ts' }),
      toolUse('NotebookEdit', { notebook_path: 'book.ipynb' }),
    ] } }),
    assistantRow(toolUse('MultiEdit', { file_path: 'dir/file.ts' }), toolUse('Write', { file_path: '~/local' })),
  ].join('\n'), '/project', false, '/home/test')
  expect(text).toContain('/home/test/local')
  for (const value of [request, '/tmp/work/src/file.ts', '/other/file.ts', '/tmp/work/sub/book.ipynb', '/project/dir/file.ts']) {
    expect(text).toContain(value)
  }
})

test('POSIX dosya adındaki ters eğik çizgi korunur, Windows yolları dönüştürülür', () => {
  const edits = (...paths: string[]) => assistantRow(...paths.map(file_path => toolUse('Edit', { file_path })))
  expect(parseSnapshot(edits('/tmp/a\\b', 'src/c\\d', 'D:\\dir\\file', '\\\\host\\share\\file'), '/work').files)
    .toEqual(['/tmp/a\\b', '/work/src/c\\d', 'D:/dir/file', '//host/share/file'])
  expect(parseSnapshot(edits('src\\file'), 'C:\\work').files).toEqual(['C:/work/src/file'])
})

test('Hatalı veya reddedilen Edit ve Write dosya sırasını değiştirmez', () => {
  const rows = [
    taskRows('1', 'Edit', { file_path: '/a' }), taskRows('2', 'Write', { file_path: '/b' }),
    taskRows('3', 'Write', { file_path: '/failed' }, true, 'disk error'),
    taskRows('4', 'Edit', { file_path: '/a' }, true, 'User rejected'),
    taskRows('5', 'Edit', { file_path: '/denied' }, true, 'User rejected'),
  ]
  expect(parseSnapshot(rows.join('\n')).files).toEqual(['/a', '/b'])
})

test('Görüntü ortam dosyası içeriğini ve gizli komut seçeneklerini saklamaz', () => {
  const fence = '\x60\x60\x60'
  const text = snapshotMarkdown([
    userRow('.env.local\ncustom_name=hidden value\nexport DB_HOST="hidden value"\nFOO=hidden\n' + fence + 'dotenv\nother=hidden\n' + fence),
    userRow('Authorization: Basic hidden\npostgres://user:hidden@host/db'),
    assistantRow(toolUse('Bash', { command: 'echo hidden > .env.production' }),
      toolUse('Bash', { command: 'deploy --api-key "hidden value" --token hidden' }),
      toolUse('Write', { file_path: '/work/.env', content: 'other=hidden' }),
      { type: 'text', text: '-----BEGIN PRIVATE KEY-----\nhidden' }),
  ].join('\n'))
  expect(text).not.toContain('hidden')
  expect(text).toContain('/work/.env')
  expect(text).toContain('deploy --api-key [redacted] --token [redacted]')
})

test('Mesaj sayısı sınırı kısa metinlerde de görünür', () => {
  const rows = Array.from({ length: 33 }, (_, i) => userRow('request ' + i))
  const text = snapshotMarkdown(rows.join('\n'))
  expect(text).toContain('[truncated, full text in transcript]')
  expect(text).not.toContain('request 0')
  expect(text).toContain('request 32')
})

test('Opus ve Sonnet 5.6 önbellek oranı sürüm sınırına uyar', () => {
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6[1m]', 'Opus 5.6', 'Sonnet 5.6']) {
    expect(cacheReadRate(model)).toBe(0.05)
  }
  for (const model of ['opus-5-61', 'sonnet-5-7']) expect(cacheReadRate(model)).toBe(0.1)
})

test('Çerez başlığının tamamı maskelenir ve komutun sonu korunur', () => {
  const input = [
    "curl -H 'Cookie: a=1; b=2' /ok", 'curl -H "Set-Cookie: a=1; HttpOnly" /ok',
    'Cookie: a="1"; b=2', 'Set-Cookie: test=1; Path=/', 'cookie sözcüğü',
  ]
  expect(parseSnapshot(userRow(input.join('\n'))).humans).toEqual([[
    "curl -H 'Cookie: [redacted]' /ok", 'curl -H "Set-Cookie: [redacted]" /ok',
    'Cookie: [redacted]', 'Set-Cookie: [redacted]', 'cookie sözcüğü',
  ].join('\n')])
})

test('Ara alanlar, parola seçenekleri ve sürümlü Discord adresi maskelenir', () => {
  const input = [
    '{"client_secret_value":"bir iki","access_token_prod":"üç","ok":1}',
    'client_secret_value: dört beş', 'ön client_secret_value: altı son',
    '--passwd=altı son', 'cmd --passwd yedi --passwd=sekiz --pwd "dokuz on" son',
    'https://discord.com/api/v10/webhooks/123/abc-DEF_1/docs',
  ]
  expect(parseSnapshot(userRow(input.join('\n'))).humans).toEqual([[
    '{"client_secret_value":[redacted],"access_token_prod":[redacted],"ok":1}',
    'client_secret_value: [redacted]', 'ön client_secret_value: [redacted] son',
    '--passwd=[redacted] son', 'cmd --passwd [redacted] --passwd=[redacted] --pwd [redacted] son',
    '[redacted]/docs',
  ].join('\n')])
})

test('Sayaç ve klavye alanları olduğu gibi kalır', () => {
  const normal = '{"max_tokens": 4096, "token_count": 12, "key_name": "ArrowUp"}\ntokensBefore: 5\nkeyboard: tr\ntoken_count: 12\nkey_name: ArrowUp'
  expect(parseSnapshot(userRow(normal)).humans).toEqual([normal])
})

test('200 KiB tek satırda tekrarlanan alan adları maskelemeyi yavaşlatmaz', () => {
  const row = userRow('secret_a'.repeat(25600))
  const start = Date.now()
  expect(parseSnapshot(row).humans[0]).toContain('[truncated')
  expect(Date.now() - start).toBeLessThan(1000)
})

test('2.0.1 tarafından maskelenen değerler iç içe ve bitişik alanlarda da gizlenir', () => {
  const cases = [
    "connect({auth:{password:'SIR'}})", "credentials: {accessKey: 'SIR'}", 'const auth = {password: "SIR"}',
    "Authentication=SqlPassword;Password='SIR'", 'keyId=1,secretKey="SIR"',
    "sqlcmd \"Authentication=SqlPassword;Password='SIR'\"", 'aws keyId=1,secretKey="SIR"',
    "call({credentials: {accessKey: 'SIR'}})", 'run auth: password="SIR"', 'f(tokens:{access_token:"SIR"})',
    'x {"auth":{"password":"SIR"}}', "node -e \"login({authType:1,password:'SIR'})\"",
    "curl -d 'author=me&password=\"SIR\"'", 'const tokenConfig = {password: "SIR"}',
    'const authOptions={clientSecret:"SIR"}', 'x auth: {\n password: "SIR" }',
    'x password:\n "SIR"', 'x token="ilk\nSIR"', 'export NAME="ilk\nSIR"', 'secretValue=\'ilk\nSIR\'',
    'H="X: 1; Cookie: a=b"\nAPI_TOKEN="SIR"', 'H="X: 1; Cookie: a=b"\n./run --token "SIR"',
    'export HEADER="Cookie: x=y"\nexport TOKEN="SIR"', '--password: iki SIR', '--db_password=iki SIR',
    'run --api-key "iki SIR"', 'x keyboard.password: SIR', 'x max_tokens.secret=SIR',
    'x authorization: Basic SIR', 'https://user:SIR@host', 'Bearer SIR', 'client_secret=iki SIR',
  ]
  expect(cases.filter(input => parseSnapshot(userRow(input)).humans[0]?.includes('SIR'))).toEqual([])
})

test('Satır başındaki tokens ve keys değerleri 2.0.1 gibi gizlenir, sayılar kalır', () => {
  for (const input of ['tokens: SIR', 'keys: SIR', 'tokens: [SIR, b]', 'KEYS: SIR', 'export keys=SIR']) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
  for (const input of ['tokens: 1200', 'keys = 3', 'bak keys: x']) expect(parseSnapshot(userRow(input)).humans).toEqual([input])
})

test('Base64 dolgusu sonraki parolanın tırnağını yutmaz', () => {
  for (const input of ['connect("AccountKey=abc==", password="ab SIR")', 'f("SharedKey=a=", token="x, SIR")']) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
})

test('Çok satırlı curl komutundaki çerez gizlenir', () => {
  for (const input of ["curl https://a.b \\\n  -b 'sid=SIR' \\\n  -d x=1", "curl https://a.b \\\n--cookie \"sid=SIR\""]) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
})

test('Alt çizgili seçenekler ve yalın auth değeri gizlenir', () => {
  for (const input of ['run --client_secret SIR', 'run --api_key "SIR"', 'run --apiKey SIR', 'x auth="SIR"', "x {auth: 'SIR'}", 'x _auth=SIR']) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
  for (const input of ['x auth: true', 'bak src/auth.ts:42', 'npm run auth:test', 'const auth = useAuth()'].map(s => 'x ' + s)) {
    expect(parseSnapshot(userRow(input)).humans[0]).toContain(input)
  }
})

test('Bitişik parola alanlarında iki değer de gizlenir', () => {
  for (const input of ['x key=1,secretKey="SIR"', "x token={password:'SIR'}", 'x token=abc;password="SIR"']) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
})

test('Kaçışlı seçenekler ve bileşik adlar değerin sonunu da gizler', () => {
  for (const flag of ['token', 'pwd', 'passwd']) {
    for (const value of ['="A\\" SIR"', " 'A\\' SIR'"]) {
      expect(parseSnapshot(userRow('run --' + flag + value + ' son')).humans[0]).not.toContain('SIR')
    }
  }
  for (const key of ['keyboard-token', 'token_count.api_key', 'keyboard-token-prod', 'token_count.api_key.prod', 'apiKeyProd']) {
    expect(parseSnapshot(userRow('x "' + key + '":"SIR"')).humans[0]).not.toContain('SIR')
  }
})

test('Çerez alanları, dizileri ve curl seçenekleri maskelenir', () => {
  for (const input of ['{"Cookie": "sid=SIR"}', "{'Cookie': 'sid=SIR'}", '"Set-Cookie":"a=SIR; Path=/"',
    '"Set-Cookie": ["a=SIR"]', '"Set-Cookie": ["a=1",\n "b=SIR"]', "curl -b 'sid=SIR'", 'curl --cookie "sid=SIR"']) {
    expect(parseSnapshot(userRow(input)).humans[0]).not.toContain('SIR')
  }
  const normal = 'git switch -b feature\ncurl example.org && git switch -b branch'
  expect(parseSnapshot(userRow(normal)).humans).toEqual([normal])
})

test('Sıradan sözcükler, sayaçlar ve auth geçen yollar korunur', () => {
  const rows = ['author: Mert', '"author": "Ali"', 'keyword: x', '"tokenizer":"x"', 'authority=x', 'keys: 3',
    'input_tokens: 1200', '"total_tokens": 500', 'tokenCount: 5', 'src/auth.ts:42', 'tests/test_auth.py::test_x',
    'http://auth.example.com:8080/a', 'npm run auth:test']
  for (const prefix of ['', 'bak ']) {
    const text = rows.map(row => prefix + row).join('\n')
    expect(parseSnapshot(userRow(text)).humans).toEqual([text])
  }
})

test('200 KiB tekrarlı tırnak ve eşittir işaretleri süreyi aşmaz', () => {
  for (const pattern of ['key="\\', '"=', 'a="', 'token=']) {
    const row = userRow('x ' + pattern.repeat(Math.ceil(204800 / pattern.length)))
    const start = Date.now()
    parseSnapshot(row)
    expect(Date.now() - start).toBeLessThan(1000)
  }
})

test('Günlükteki hata tek satırdır, maskelenir ve kısalır', () => {
  const stopped = 'HooksError: stopover: $.command.run: the session was stopped and nobody has sent input since'
  expect(errorSummary(stopped)).toBe(stopped)
  expect(errorSummary(Error('a\r\n  b\tc'))).toBe('Error: a b c')
  expect(errorSummary(undefined)).toBe('undefined')
  const secret = 'ghp_' + 'aB3d'.repeat(9)
  expect(errorSummary('git push ' + secret + ' reddedildi')).toBe('git push [redacted] reddedildi')
  // The cut must not leave the first half of a secret behind.
  const cut = errorSummary('x'.repeat(280) + ' ' + secret)
  expect(cut).not.toContain('ghp_')
  expect(errorSummary('y'.repeat(1000))).toBe('y'.repeat(299) + '…')
})

test('Motorun iki eklenti engeli kendi gerekçesiyle tanınır', () => {
  expect(hostHold(Error('$.command.run: the session was stopped and nobody has sent input since'))).toBe('stopped')
  expect(hostHold(Error('$.command.run: the session is waiting for auto mode'))).toBe('waiting')
  for (const other of [undefined, 'blocked', 'the run was stopped', Error('compaction here runs inside a turn')]) expect(hostHold(other)).toBe(undefined)
})

test('Tanınmayan sonuç da yeniden denenir, aralık seyrelir ve sonunda yanıt beklenir', () => {
  expect(retryKind('failed:yeni')).toBe('backoff')
  expect(retryKind('skipped:yeni')).toBe('backoff')
  expect(['compacted', 'compacted:in-turn', 'saved:engine-compacted'].map(retryKind)).toEqual(['done', 'done', 'done'])
  expect([0, 1, 2, 3, 4, 9].map(n => retryDelay('backoff', n, false) / MINUTE)).toEqual([1, 1, 5, 10, 20, 20])
  expect([false, true].map(again => retryDelay('wait', 7, again) / MINUTE)).toEqual([1, 5])
  expect([2, 3, 5, 6].map(n => [retriesSpent(n), retriesSpent(n, true)])).toEqual([[false, false], [false, true], [false, true], [true, true]])
  // A session saved by 2.0.2 has given up with nextAt null. The next answer brings it back.
  expect(waitsForAnswer({ attempts: 3, nextAt: null, last: 'limit:failed:command' })).toBe(true)
  expect(waitsForAnswer({ attempts: 6, nextAt: 5, waits: true, last: 'limit:failed:command' })).toBe(true)
  expect(waitsForAnswer({ attempts: 2, nextAt: 5, last: 'limit:failed:command' })).toBe(false)
  expect(waitsForAnswer(null)).toBe(false)
})

test('Şerit uyarısı neyin beklendiğini söyler', () => {
  const auto = settings({ mode: 'auto' })
  const row = (value: typeof initial.auto, s = auto) => autoAlert(s, { ...initial, auto: value }, 'tr')
  const nextAt = new Date(2026, 11, 23, 14, 5).getTime()
  expect(row({ attempts: 2, nextAt, last: 'limit:failed:compact' })).toBeNull()
  expect(row({ attempts: 3, nextAt, last: 'limit:failed:compact' })).toBe('Otomatik özet yapılamadı, saat 14:05 olunca yeniden denenecek')
  expect(row({ attempts: 6, nextAt, waits: true, last: 'limit:failed:compact' })).toBe('Otomatik özet yapılamadı, sonraki yanıttan sonra yeniden denenecek')
  expect(row({ attempts: 0, nextAt: null, last: 'limit:skipped:stopped' })).toContain('Tur durduruldu')
  expect(row({ attempts: 3, nextAt, last: 'limit:failed:compact' }, settings({ mode: 'manual' }))).toBeNull()
})

test('Çalışan ajan notu tek satırlı, sınırlı ve maskelidir', () => {
  expect(agentNote([])).toBe('')
  const secret = 'ghp_' + 'aB3d'.repeat(9)
  const note = agentNote([{ id: 'a1', type: 'Explore', description: 'tara\n' + secret + ' ' + 'x'.repeat(300) }])
  expect(note.split('\n')).toHaveLength(2)
  expect(note).not.toContain('ghp_')
  expect(note.split('\n')[1]!.length).toBeLessThan(160)
  expect(agentNote(Array.from({ length: 30 }, (_, i) => ({ id: 'a' + i, type: 't', description: 'd' }))).split('\n')).toHaveLength(21)
})

test('Motor sınırı oranı bağlamın hemen altındadır', () => {
  expect(compactPercent(500000, 1000000)).toBe(48)
  expect(compactPercent(60000, 1000000)).toBe(4)
  expect(compactPercent(1000, 1000000)).toBe(1)
  expect(compactPercent(1200000, 1000000)).toBe(99)
  for (let n = 60000; n < 1000000; n += 7919) expect(compactPercent(n, 1000000) * 10000).toBeLessThan(n)
})
