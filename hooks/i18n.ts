export type Language = 'tr' | 'en'

function activity(labels: {
  note: string; official: string; auto: string; compacted: string; cleared: string
  skipped: string; failed: string; noteFailed: string
}) {
  return (kind: unknown, result: string) => {
    if (result === 'saved:note' || result === 'saved:engine-compacted') return labels.note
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
    compact: 'Kaydet ve özetle', handoff: 'Kaydet, yeni oturum', dismiss: 'Gizle',
    settings: 'Ayarlar', contextLabel: 'Bağlam', limitLabel: 'Sınır',
    maxThreshold: (n: string) => 'Bu modelde sınır en fazla ' + n,
    thresholdSaved: (n: string) => 'Sınır ' + n + ' yapıldı (tüm oturumlar)',
    note: 'Sadece notu kaydet', writing: 'Stopover: oturum notunu kaydediyorum.',
    alreadyCompacted: 'Not kaydedildi, sohbet zaten özetlendi.',
    reused: 'Güncel notla yeni oturuma geçiliyor.',
    saved: 'Not kaydedildi, sohbet olduğu gibi duruyor.',
    card: 'Stopover: notu kaydedip sohbeti özetliyorum.',
    closing: 'Stopover: notu kaydedip yeni oturuma geçiyorum.',
    cardFailed: 'Not kaydedilemedi, sohbet değişmedi.',
    noteMissing: 'Not dosyası oluşturulamadı. Klasörü ve yazma iznini kontrol et.',
    snapshotFailed: 'Anlık görüntü doğrulanamadı. Özetleme durdu.',
    failed: 'İşlem tamamlanamadı.', cancelled: 'İşlem iptal edildi.',
    queued: 'Oturum notu sıraya alındı.', done: 'Oturum özetlendi.',
    clearFailed: 'Oturum temizlenemedi. /clear yaz.',
    busy: 'Oturum meşgul.', background: 'Arka planda komut çalışıyor.',
    draft: 'Gönderilmemiş bir taslak var.',
    file: 'Not dosyası', history: 'Son kayıtlar', recent: 'Son', focus: '[neyi korusun]',
    event: activity({
      note: 'not kaydedildi', official: 'Claude Code özetledi', auto: 'otomatik özet', compacted: 'özetlendi',
      cleared: 'yeni oturuma geçildi', skipped: 'işlem atlandı', failed: 'yapılamadı', noteFailed: 'not kaydedilemedi',
    }),
    commands: {
      stopover: 'Durumu ve son kayıtları göster',
      'stopover-compact': 'Notu kaydet ve sohbeti özetle',
      'stopover-handoff': 'Notu kaydet ve yeni oturuma geç',
      'stopover-note': 'Sadece notu kaydet, sohbet değişmez',
    },
  },
  en: {
    context: (n: string, limit: string) => 'Context ' + n + ' / ' + limit,
    compact: 'Save and compact', handoff: 'Save, new session', dismiss: 'Hide',
    settings: 'Settings', contextLabel: 'Context', limitLabel: 'Limit',
    maxThreshold: (n: string) => 'This model allows up to ' + n,
    thresholdSaved: (n: string) => 'Limit set to ' + n + ' (all sessions)',
    note: 'Save note only', writing: 'Stopover: saving the session note.',
    alreadyCompacted: 'Note saved; the conversation was already compacted.',
    reused: 'Starting a new session with the latest note.',
    saved: 'Note saved. The conversation is unchanged.',
    card: 'Stopover: saving the note, then compacting.',
    closing: 'Stopover: saving the note, then starting a new session.',
    cardFailed: 'Could not save the note. The conversation is unchanged.',
    noteMissing: 'Could not create the note. Check the folder and write permissions.',
    snapshotFailed: 'Could not verify the snapshot. Compaction stopped.',
    failed: 'Could not complete the operation.', cancelled: 'Operation cancelled.',
    queued: 'Session note queued.', done: 'Session compacted.',
    clearFailed: 'Could not clear the session. Run /clear.',
    busy: 'Session busy.', background: 'A background command is running.',
    draft: 'You have an unsent draft.',
    file: 'Note', history: 'Recent activity', recent: 'Recent', focus: '[focus]',
    event: activity({
      note: 'note saved', official: 'Claude Code compacted', auto: 'auto compact', compacted: 'compacted',
      cleared: 'new session started', skipped: 'skipped', failed: 'failed', noteFailed: 'note failed',
    }),
    commands: {
      stopover: 'Show status and recent entries',
      'stopover-compact': 'Save the note and compact the conversation',
      'stopover-handoff': 'Save the note and start a new session',
      'stopover-note': 'Save the note only and keep the conversation as it is',
    },
  },
}
