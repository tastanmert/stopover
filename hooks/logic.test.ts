import { expect, test } from 'claude-code/testing'
import type { SessionUsage } from 'claude-code'
import { messages } from './i18n'
import { cardHeading, checked, initial, desktopFallback, detectLanguage, verifyCard, ownedCardKey, HANDOFF_READY, maxThreshold, meter, MINUTE, mismatch,
  parseSnapshot, recheckCard, settings, snapshotMarkdown, threshold } from './logic'

const usage = (tokens: number, minutes = 60): SessionUsage => ({
  startedAt: 0, rateLimits: [], context: { tokens, window: 1000000 },
  promptCache: { ttl: '1h', expiresAt: minutes * MINUTE, isWarm: minutes > 0 },
})

const defaults = settings({})

test('Eski oturum alanları yok sayılır', () => {
  const legacy = { ...initial, cardKey: 'abcd1234', mode: 'auto', automatic: 1, paused: true, gateDisabled: true, idleSince: 100 }
  expect(checked(legacy)).toEqual({ ...initial, cardKey: 'abcd1234' })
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

test('1M pencerede motor özetinden önce 60K pay bırakılır', () => {
  const u = usage(0)
  const engine = { window: 1000000, engineAt: 367000 }
  for (const compactAt of [400000, 600000]) {
    expect(threshold(u, settings({ compactAt }), engine)).toBe(307000)
  }
  expect(threshold(u, settings({ compactAt: 600000 }), { window: 1000000 })).toBe(600000)
  expect(threshold(u, settings({ compactAt: 150000 }), engine)).toBe(150000)
})

test('Panelin üst sınırı kayıtlı eşikten bağımsızdır', () => {
  const u = usage(0)
  expect(maxThreshold(u)).toBe(600000)
  expect(maxThreshold(u, { window: 400001, engineAt: 367000 })).toBe(240000)
  expect(maxThreshold(u, { window: 1000000, engineAt: 367000 })).toBe(307000)
})

test('Ayar varsayılanları ve dil seçimi', () => {
  expect(defaults).toEqual({ meter: 'threshold', mode: 'manual', compactAt: 250000, language: 'auto', handoffFile: '' })
  const config = { meter: 'always', mode: 'auto', compactAt: 125000, language: 'tr', handoffFile: '/work/note.md' }
  expect(settings(config)).toEqual(config)
  expect(settings({ compactAt: -1, language: 'fr', handoffFile: 'test' })).toEqual(defaults)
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

test('Eşik pozitif ve güvenli tam sayı olmalı', () => {
  for (const compactAt of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '9007199254740992', '1.5', '0', '12abc']) {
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

test('Motor özetinden önce kart için 60K kalır', () => {
  const u = usage(200000)
  const engine = { window: 400000, engineAt: 260000 }
  expect(threshold(u, defaults, engine)).toBe(200000)
  expect(meter(u, defaults, 'tr', engine).row).toContain('/ 200K')
})

test('Şerit yalnız etkin eşiğe bağlıdır', () => {
  for (const left of [0, 12]) {
    expect(meter(usage(249999, left), defaults, 'tr').row).toBeNull()
    expect(meter(usage(312000, left), defaults, 'tr').row).toBe('Bağlam 312K / 250K · uyarı sınırı geçildi')
  }
})

test('Kart başlığı yalnız bir kez geçmeli ve içeriği değişmeli', () => {
  const card = '## A\n' + 'x'.repeat(3200)
  expect(verifyCard(card, card + 'y', '## A').block).toBe(card + 'y')
  expect(verifyCard(card, card + '\n## B\nYeni', '## A').block).toBeUndefined()
  expect(verifyCard('', card + '\n## A\nYeni', '## A').block).toBeUndefined()
  expect(verifyCard('', '## A\n ', '## A').block).toBeUndefined()
  expect(cardHeading('STOPOVER-CARD: ## A\nSTOPOVER-CARD-READY')).toBe('## A')
  expect(cardHeading('STOPOVER-CARD: ## A\nSTOPOVER-CARD-READY\nx')).toBeUndefined()
  expect(cardHeading('STOPOVER-CARD: ## A\nSTOPOVER-HANDOFF-READY', HANDOFF_READY)).toBe('## A')
})

test('Yüzde 25 dahil, daha büyük sapma kayda girer', () => {
  expect(mismatch('300k 0.5 M', 400000)).toBe(false)
  expect(mismatch('299.9 K', 400000)).toBe(true)
  expect(mismatch('0.501m', 400000)).toBe(true)
})

test('Kesik satır, araç sonuçları, bakım, meta ve dosya içerikleri görüntüye girmez', () => {
  const user = (content: unknown, isMeta = false) => ({ type: 'user', isMeta, message: { content } })
  const tool = (name: string, input: unknown) => ({ type: 'tool_use', name, input })
  const text = (text: string) => ({ type: 'text', text })
  const rows = [
    user('  İlk\nmesaj  '), user([text('ikinci'), text('satır')]), user('meta', true),
    user([text('gizli'), { type: 'tool_result', content: 'çıktı' }]), user('Stopover: bakım'),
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
  expect(parsed).toEqual({ humans: ['  İlk\nmesaj  ', 'ikinci\nsatır'], files: ['/b', '/a', '/c'], commands: ['pwd'],
    todos: ['[in_progress] test', '[pending] yaz'], assistant: 'son' })
})

test('Görüntü son kayıtları ve Markdown sınırlarını korur', () => {
  const lines = []
  for (let i = 0; i < 45; i++) {
    lines.push(JSON.stringify({ type: 'user', message: { content: String(i) + 'a'.repeat(2100) } }),
      JSON.stringify({ type: 'assistant', message: { content: [
        { type: 'tool_use', name: 'Write', input: { file_path: '/' + i } },
        { type: 'tool_use', name: 'Bash', input: { command: String(i) + 'x'.repeat(320) } },
      ] } }))
  }
  lines.push(JSON.stringify({ type: 'assistant', message: { content: 'y'.repeat(1600) + 'son' } }))
  const tail = lines.join('\n')
  const result = parseSnapshot(tail)
  expect(result.humans).toHaveLength(8)
  expect(result.humans[0]?.slice(0, 2)).toBe('37')
  expect(result.humans[0]).toHaveLength(2000)
  expect(result.humans[0]?.endsWith('[truncated, full text in transcript]')).toBe(true)
  expect(result.files).toHaveLength(40)
  expect(result.files[0]).toBe('/5')
  expect(result.commands).toHaveLength(15)
  expect(result.commands[0]).toHaveLength(300)
  expect(result.commands[0]?.slice(0, 2)).toBe('30')
  const marker = '[truncated, full text in transcript]'
  expect(result.commands[0]?.endsWith(marker)).toBe(true)
  expect(result.assistant).toBe(marker + 'y'.repeat(1497 - marker.length) + 'son')
  const text = snapshotMarkdown(tail)
  expect(text.length <= 24000).toBe(true)
  expect(text).toContain('/44')
  expect(text).toContain('son')
})

test('Masaüstünde bilinen hata durum bilgisi yoksa da yeter, meşgulse yetmez', () => {
  const error = Error('compaction here runs inside a turn')
  expect(desktopFallback(undefined, error)).toBe(true)
  expect(desktopFallback(undefined, Error('other'))).toBe(false)
  expect(desktopFallback('busy', error)).toBe(false)
  expect(desktopFallback('waiting', error)).toBe(false)
  expect(desktopFallback('idle', Error('other'))).toBe(true)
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

test('Görüntü son isteğe öncelik verir, görev sırasını ve komut başına bir satırı korur', () => {
  const text = snapshotMarkdown([userRow('ilk'), userRow('ikinci'), userRow('son'),
    planRow({ items: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }] }),
    assistantRow({ type: 'text', text: 'yanıt' }, toolUse('Edit', { file_path: '/a' }), toolUse('Edit', { file_path: '/b' }),
      toolUse('Bash', { command: 'pwd' }), toolUse('Bash', { command: 'bir\r\niki\nüç' }))].join('\n'))
  expect(text).toBe(['## Latest user message\nson', '## Tasks\n[completed] A\n[pending] B',
    '## Last assistant reply\nyanıt', '## Earlier user messages (newest first)\nikinci\n\nilk',
    '## Files edited (newest first)\n/b\n/a', '## Bash commands (newest first)\n- bir \\n iki \\n üç\n- pwd'].join('\n\n') + '\n')
  expect(snapshotMarkdown(userRow('tek'))).toBe('## Latest user message\ntek\n')
})

test('Görüntü gizli bilgi biçimlerini maskeler, normal metni korur', () => {
  const token = 'a'.repeat(20)
  for (const secret of ['sk-' + token, 'sk-ant-0123456789', 'github_pat_' + token,
    ...[...'pousr'].map(c => 'gh' + c + '_' + token), ...[...'abprs'].map(c => 'xox' + c + '-12345-6789'),
    'AKIA' + 'A'.repeat(16), 'eyJabcdefgh.abcdefgh.abcdefgh',
    '-----BEGIN RSA PRIVATE KEY-----\nörnek\n-----END RSA PRIVATE KEY-----']) {
    expect(snapshotMarkdown(userRow('ön ' + secret + ' son'))).toBe('## Latest user message\nön [redacted] son\n')
  }
  expect(snapshotMarkdown(userRow('Bearer aBcD1234+./~=-'))).toContain('Bearer [redacted]')
  for (const key of ['MY_API_KEY', 'Key', 'auth_token', 'Secret', 'password', 'PaSsWd', 'pwd']) {
    expect(snapshotMarkdown(userRow(key + '=abc123 ' + key + ': "iki kelime" son')))
      .toContain(key + '=[redacted] ' + key + ': [redacted] son')
  }
  const normal = 'stopover-compact skip /work/mod/hooks/logic.ts risk-assessment-template-file task-' + token
  expect(snapshotMarkdown(userRow(normal))).toBe('## Latest user message\n' + normal + '\n')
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

test('Kart sona, başa veya araya boş satırla eklenebilir', () => {
  const before = '## B\nbir\n\n## C\niki\n'
  const card = '## A\nyeni'
  for (const after of [before + '\n' + card + '\n', card + '\n\n' + before,
    '## B  \r\nbir\t\r\n\r\n \r\n' + card + '\n\n## C\niki\n']) {
    expect(verifyCard(before, after, '## A').block).toBe(card)
  }
})

test('BOM ilk kartın başlığını ve sahibini gizlemez', () => {
  const heading = '## A · custom'
  const before = '\uFEFF' + heading + '\r\neski\r\n## B\r\nkoru'
  expect(verifyCard(before, before.replace('eski', 'yeni'), heading).block).toBe(heading + '\r\nyeni')
  expect(ownedCardKey(before, heading, null, 'abcdefgh')).toBeNull()
})

test('CRLF ve sondaki boşluklar kart dışındaki metni değiştirmez', () => {
  const before = '## B  \r\nkoru\t\r\n\r\n## A\r\neski\r\n## C\r\nson  \r\n\r\n'
  const after = '## B\nkoru\n\n## A\nyeni\n## C\nson'
  expect(verifyCard(before, after, '## A').block).toBe('## A\nyeni')
  expect(verifyCard(after, before, '## A').block).toBe('## A\r\neski')
})

test('2 MiB notta kart doğrulanır ve son bölüm korunur', () => {
  const before = '## A\neski\n## B\n' + 'abcdefghijklmno\n'.repeat(131072)
  expect(verifyCard(before, before.replace('eski', 'yeni'), '## A').block).toBe('## A\nyeni')
})

function verifyEdit(pre: string, post: string, heading: string, knownKey?: string) {
  return verifyCard(pre, post, heading, knownKey, [{ pre, post }])
}

test('Araç çağrısı başka bölümün metnini, varlığını ve sırasını korumalı', () => {
  const before = '## B\nbir\n\n## C\niki'
  const after = '## A\r\nyeni\r\n' + before
  expect(verifyCard(before, after, '## A').block).toBe('## A\r\nyeni')
  for (const changed of [after.replace('bir', 'bir!'), after.split('## C')[0]!, '## A\nyeni\n## C\niki\n\n## B\nbir']) {
    expect(verifyEdit(before, changed, '## A').error).toBe('failed:card-others-changed')
  }
})

const ownHeading = '## 2026-12-16 12:00 · A · abcd1234'
const ownCard = ownHeading + '\nA2\n'
const peerCard = '## 2026-12-16 11:00 · B · 44f2bcda\nB1\n'
const intro = '---\nupdated: 2026-12-16\n---\n# Not\nGiriş\n\n'
const history = '## Önceki oturumlar\nKoru'

test('Diğer oturum aynı anahtarla başlığını ve içeriğini güncelleyebilir', () => {
  const before = ownHeading + '\nA1\n' + peerCard
  const after = ownCard + peerCard.replace('11:00 · B', '12:01 · Yeni etiket').replace('B1', 'B2')
  expect(verifyCard(before, after, ownHeading).block).toBe(ownCard.trimEnd())
})

test('Başka oturumun kartı silinemez veya farklı anahtarla değiştirilemez', () => {
  const before = intro + peerCard + history
  for (const replacement of ['', peerCard.replace('44f2bcda', 'cafe1234')]) {
    const after = intro + ownCard + replacement + history
    expect(verifyEdit(before, after, ownHeading).error).toBe('failed:card-others-changed')
    expect(verifyCard(before, after, ownHeading, undefined, []).block).toBe(ownCard.trimEnd())
  }
})

test('Eşzamanlı kart eklenirken giriş ve anahtarsız bölümler korunur', () => {
  for (const part of [history, '# Ek · 44f2bcda\nKoru', '## Arşiv · abcdefgh\nKoru', '## Eski · abcd1234\nKoru']) {
    const after = intro + ownCard + peerCard + part.replace('Koru', 'Değişti')
    expect(verifyEdit(intro + part, after, ownHeading).error).toBe('failed:card-others-changed')
  }
  expect(verifyEdit(intro, intro.replace('Giriş', '') + ownCard + peerCard, ownHeading).error).toBe('failed:card-others-changed')
})

test('Yeni kart en üste eklenirken diğer oturumların sırası değişebilir', () => {
  const third = '## 2026-12-16 10:00 · C · 12ab-345\nC1\n'
  const before = intro + peerCard + third + history
  const after = intro + ownCard + third + peerCard + history
  expect(verifyCard(before, after, ownHeading).block).toBe(ownCard.trimEnd())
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

test('Karttan sonraki # Ek silinemez', () => {
  const before = '## A\neski\n# Ek\nkoru'
  const updated = '## A\nyeni\n### Ayrıntı\nbilgi'
  expect(verifyEdit(before, updated, '## A').error).toBe('failed:card-others-changed')
  expect(verifyCard(before, updated + '\n# Ek\nkoru', '## A').block).toBe(updated)
})

test('İlk yabancı başlık sahiplenilemez, yeni proje anahtarı kaydedilebilir', () => {
  const foreign = '## A · custom'
  const own = '## B · abcd1234'
  const id = 'abcd1234-5678'
  expect(ownedCardKey(foreign, foreign, null, id)).toBeNull()
  expect(ownedCardKey(own, own, null, id)).toBe('abcd1234')
  expect(ownedCardKey(own, foreign, null, id)).toBe('custom')
  expect(ownedCardKey(foreign, foreign, 'custom', id)).toBe('custom')
  expect(ownedCardKey(foreign, own, 'custom', id)).toBeNull()
})

test('Eski anahtarlı bölüm yoksa proje protokolünün yeni anahtarı kabul edilir', () => {
  const id = '1bdcee80-4854'
  const before = '## 2026-12-17 02:02 · Paket · 5cbbc879\n- eski\n\n## 2026-12-16 · Başka · 0ff9aa05'
  const updated = '## 2026-12-17 02:06 · Paket · 5cbbc879'
  expect(ownedCardKey(before, updated, '1bdcee80', id)).toBe('5cbbc879')
  expect(ownedCardKey(before, '## 2026-12-16 · Başka · 0ff9aa05', '1bdcee80', id)).toBeNull()
  expect(ownedCardKey('## X · 1bdcee80\n' + before, updated, '1bdcee80', id)).toBeNull()
})

test('Composer isteği korunur, özet satırları elenir', () => {
  const row = (content: string, isCompactSummary = false) => JSON.stringify({
    type: 'user', origin: { kind: 'composer' }, isCompactSummary, message: { content: [{ type: 'text', text: content }] },
  })
  const tail = [row('Stopover: istek'), row('özet', true), userRow('This session is being continued from a previous conversation that ran out of context. Summary: ...')].join('\n')
  expect(parseSnapshot(tail).humans).toEqual(['Stopover: istek'])
})

test('24 bin karakter içinde son 20 bin karakterlik istek tam kalır', () => {
  const latest = 'a'.repeat(19997) + 'son'
  const earlier = Array.from({ length: 7 }, (_, i) => userRow(String(i) + 'b'.repeat(2100)))
  const tail = [...earlier, userRow(latest), planRow({ items: [{ content: 'görev', status: 'pending' }] })].join('\n')
  const text = snapshotMarkdown(tail)
  expect(text.length <= 24000).toBe(true)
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

test('Kayıtlı anahtar saati değişen başlığı tanır, yalnız başlığı değiştirmek yetmez', () => {
  const before = '## 12:10 · demo\neski\n## Other\nkoru'
  const heading = '## 12:20 · demo'
  const after = before.replace('12:10', '12:20')
  expect(verifyCard(before, after, heading, 'demo').error).toBe('failed:card')
  expect(verifyEdit(before, after.replace('eski', 'yeni'), heading, 'demo').block).toBe(heading + '\nyeni')
  expect(verifyEdit(before, after.replace('eski', 'yeni'), heading).error).toBe('failed:card-others-changed')
})
