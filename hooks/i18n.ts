export type Language = 'tr' | 'en'
type Mode = 'auto' | 'manual'

function activity(labels: {
  note: string; official: string; auto: string; compacted: string; cleared: string
  skipped: string; failed: string; noteFailed: string
}) {
  return (kind: unknown, result: string) => {
    if (result === 'saved:note') return labels.note
    if (result === 'compacted' || result.startsWith('compacted:')) {
      if (kind === 'official') return labels.official
      return kind === 'auto' ? labels.auto : labels.compacted
    }
    if (result === 'cleared') return labels.cleared
    if (result.startsWith('skipped:')) return labels.skipped
    if (result.startsWith('failed:')) return kind === 'note' ? labels.noteFailed : labels.failed
  }
}

export const messages = {
  tr: {
    context: (n: string, limit: string) => 'Bağlam ' + n + ' / ' + limit,
    cold: 'önbellek soğudu', unknown: 'önbellek bilinmiyor',
    remaining: (n: number) => 'önbellek ' + n + ' dk',
    cost: (n: number) => 'önbellek soğudu, sonraki mesaj ~' + n + ' kat pahalı',
    late: 'Özet zamanı geçti · yeni oturuma geçebilirsin',
    compact: 'Kaydet ve özetle', handoff: 'Kaydet, yeni oturum', dismiss: 'Gizle',
    settings: 'Ayarlar', modes: { auto: 'Açık', manual: 'Kapalı' },
    modeLabel: 'Otomatik özet:', limitLabel: 'Sınır:',
    maxThreshold: (n: string) => 'Bu modelde sınır en fazla ' + n,
    thresholdSaved: (n: string) => 'Sınır ' + n + ' yapıldı (tüm oturumlar)',
    modeSaved: (mode: Mode) => (mode === 'auto' ? 'Otomatik özet açıldı' : 'Otomatik özet kapatıldı') + ' (tüm oturumlar)',
    pause: 'Bu oturumda durdur', resume: 'Otomatiği sürdür', paused: 'bu oturumda durduruldu',
    pauseOn: 'Bu oturumda otomatik özet durduruldu.', pauseOff: 'Otomatik özet yeniden açık.',
    scheduled: (n: number) => n < 1 ? 'birazdan özetlenecek' : '~' + n + ' dk sonra özetlenecek',
    waiting: 'özet bekliyor: ', agents: (n: number) => n + ' ajan çalışıyor', shells: (n: number) => n + ' komut çalışıyor',
    working: 'tur bitince',
    note: 'Sadece notu kaydet', writing: 'Stopover: oturum notunu kaydediyorum.',
    saved: 'Not kaydedildi, sohbet olduğu gibi duruyor.',
    card: 'Stopover: notu kaydedip sohbeti özetliyorum.',
    closing: 'Stopover: notu kaydedip yeni oturuma geçiyorum.',
    cardFailed: 'Not kaydedilemedi, sohbet değişmedi.',
    noteMissing: 'Not dosyası oluşturulamadı. Klasörü ve yazma iznini kontrol et.',
    usage: 'Bu oturumda otomatik özeti açmak için /stopover auto, kapatmak için /stopover manual yaz.',
    snapshotFailed: 'Anlık görüntü doğrulanamadı. Özetleme durdu.',
    failed: 'İşlem tamamlanamadı.', cancelled: 'İşlem iptal edildi.',
    queued: 'Oturum notu sıraya alındı.', done: 'Oturum özetlendi.',
    clearFailed: 'Oturum temizlenemedi. /clear yaz.',
    busy: 'Oturum meşgul.', background: 'Arka planda komut çalışıyor.',
    draft: 'Gönderilmemiş bir taslak var.',
    coldStop: 'Önbellek soğudu. /stopover-handoff ile devredebilirsin.',
    mode: { auto: 'Otomatik özet açık', manual: 'Otomatik özet kapalı' },
    file: 'Not dosyası', history: 'Son kayıtlar', recent: 'Son: ', focus: '[neyi korusun]',
    event: activity({
      note: 'not kaydedildi', official: 'Claude Code özetledi', auto: 'otomatik özet', compacted: 'özetlendi',
      cleared: 'yeni oturuma geçildi', skipped: 'özet ertelendi', failed: 'yapılamadı', noteFailed: 'not kaydedilemedi',
    }),
    commands: {
      stopover: 'Durumu göster; /stopover auto veya manual bu oturumda otomatiği açar/kapatır',
      'stopover-compact': 'Notu kaydet ve sohbeti özetle',
      'stopover-handoff': 'Notu kaydet ve yeni oturuma geç',
      'stopover-note': 'Sadece notu kaydet, sohbet değişmez',
    },
  },
  en: {
    context: (n: string, limit: string) => 'Context ' + n + ' / ' + limit,
    cold: 'cache cold', unknown: 'cache unknown',
    remaining: (n: number) => 'cache ' + n + ' min',
    cost: (n: number) => 'cache cold, next message costs ~' + n + 'x',
    late: 'Compaction window missed · start a new session',
    compact: 'Save and compact', handoff: 'Save, new session', dismiss: 'Hide',
    settings: 'Settings', modes: { auto: 'On', manual: 'Off' },
    modeLabel: 'Auto compact:', limitLabel: 'Limit:',
    maxThreshold: (n: string) => 'This model allows up to ' + n,
    thresholdSaved: (n: string) => 'Limit set to ' + n + ' (all sessions)',
    modeSaved: (mode: Mode) => (mode === 'auto' ? 'Auto compact on' : 'Auto compact off') + ' (all sessions)',
    pause: 'Pause in this session', resume: 'Resume auto compact', paused: 'paused in this session',
    pauseOn: 'Auto compact paused in this session.', pauseOff: 'Auto compact resumed.',
    scheduled: (n: number) => n < 1 ? 'compacting shortly' : 'compacting in ~' + n + ' min',
    waiting: 'waiting: ', agents: (n: number) => n + (n === 1 ? ' agent running' : ' agents running'),
    shells: (n: number) => n + (n === 1 ? ' command running' : ' commands running'), working: 'after this turn',
    note: 'Save note only', writing: 'Stopover: saving the session note.',
    saved: 'Note saved. The conversation is unchanged.',
    card: 'Stopover: saving the note, then compacting.',
    closing: 'Stopover: saving the note, then starting a new session.',
    cardFailed: 'Could not save the note. The conversation is unchanged.',
    noteMissing: 'Could not create the note. Check the folder and write permissions.',
    usage: 'Use /stopover auto or /stopover manual to turn auto compact on or off in this session.',
    snapshotFailed: 'Could not verify the snapshot. Compaction stopped.',
    failed: 'Could not complete the operation.', cancelled: 'Operation cancelled.',
    queued: 'Session note queued.', done: 'Session compacted.',
    clearFailed: 'Could not clear the session. Run /clear.',
    busy: 'Session busy.', background: 'A background command is running.',
    draft: 'You have an unsent draft.',
    coldStop: 'The cache is cold. Use /stopover-handoff to start a new session.',
    mode: { auto: 'Auto compact on', manual: 'Auto compact off' },
    file: 'Note', history: 'Recent activity', recent: 'Recent: ', focus: '[focus]',
    event: activity({
      note: 'note saved', official: 'Claude Code compacted', auto: 'auto compact', compacted: 'compacted',
      cleared: 'new session started', skipped: 'compaction skipped', failed: 'failed', noteFailed: 'note failed',
    }),
    commands: {
      stopover: 'Show status or use /stopover auto or manual to turn auto compact on or off in this session',
      'stopover-compact': 'Save the note and compact the conversation',
      'stopover-handoff': 'Save the note and start a new session',
      'stopover-note': 'Save the note only and keep the conversation as it is',
    },
  },
}
