export type Language = 'tr' | 'en'

function activity(labels: {
  note: string; autoNote: string; autoCompact: string; official: string; auto: string; compacted: string; cleared: string
  skipped: string; busy: string; changed: string; notCleared: string; engine: string
  failed: string; noteFailed: string
}) {
  return (kind: unknown, result: string) => {
    if (kind === 'auto-compact' && result === 'compacted:summarizer') return labels.autoCompact
    if (kind === 'auto-note' && (result === 'saved:note' || result === 'saved:fresh-card')) return labels.autoNote
    if (result === 'saved:note' || result === 'saved:engine-compacted') return labels.note
    if (result === 'compacted' || result.startsWith('compacted:')) {
      if (kind === 'official') return labels.official
      return kind === 'auto' ? labels.auto : labels.compacted
    }
    if (result === 'cleared') return labels.cleared
    if (result === 'skipped:blocked') return labels.busy
    if (result === 'skipped:session-changed') return labels.changed
    if (result === 'skipped:handoff-not-cleared') return labels.notCleared
    if (result === 'skipped:engine-compacted') return labels.engine
    if (result.startsWith('skipped:')) return labels.skipped
    if (result.startsWith('failed:')) return kind === 'note' || kind === 'auto-note' ? labels.noteFailed : labels.failed
  }
}

export const messages = {
  tr: {
    context: (n: string, limit: string) => 'Bağlam ' + n + ' / ' + limit,
    over: 'uyarı sınırı geçildi',
    compact: 'Özetle, devam et', handoff: 'Yeni oturuma geç', dismiss: 'Gizle',
    settings: 'Ayarlar', contextLabel: 'Bağlam', limitLabel: 'Uyarı',
    modeLabel: 'Mod', modes: { manual: 'Manuel', auto: 'Otomatik' },
    autoEnabled: (n: string) => 'Otomatik: bağlam ' + n + ' olunca önce not alınır, Claude boşta kalınca sohbet özetlenir.',
    manualEnabled: 'Manuel: not yalnız düğmeyle alınır.',
    autoWriting: 'Stopover: bağlam uyarı sınırını geçti, oturum notu alınıyor.',
    autoCompacting: 'Stopover: bağlam uyarı sınırını geçti. Önce not alınıyor, sonra sohbet özetlenecek.',
    idleCompacting: 'Stopover: oturum uzun süredir boşta. Önce not alınıyor, sonra sohbet özetlenecek.',
    autoDone: 'Not alındı ve sohbet özetlendi.',
    maxThreshold: (n: string) => 'Bu model en fazla ' + n + ' alıyor',
    thresholdSaved: (n: string) => 'Bağlam ' + n + ' olunca uyaracağım (tüm oturumlar)',
    note: 'Sadece not al', writing: 'Stopover: oturum notu alınıyor.',
    alreadyCompacted: 'Not alındı. Claude Code bu arada sohbeti kendisi özetledi.',
    reused: 'Not zaten güncel, yeni oturum açılıyor.',
    saved: 'Not alındı, sohbet olduğu gibi duruyor.',
    card: 'Stopover: önce not alınıyor, sonra sohbet özetlenecek.',
    closing: 'Stopover: önce not alınıyor, sonra yeni oturum açılacak.',
    cardFailed: 'Not alınamadı, sohbete dokunulmadı.',
    noteMissing: 'Not dosyası oluşturulamadı. Klasörü ve yazma iznini kontrol et.',
    snapshotFailed: 'Yedek kopya alınamadı, sohbet özetlenmedi.',
    failed: 'İşlem tamamlanamadı.', cancelled: 'İşlem iptal edildi.',
    queued: 'Not yazılıyor.', done: 'Not alındı, sohbet özetlendi.',
    autoCompacted: (before: string, after: string, backup: boolean) =>
      'Claude Code sohbeti otomatik özetledi (' + before + ' → ' + after + ').' + (backup ? ' Yedek kopya alındı.' : ''),
    clearFailed: 'Yeni oturum açılamadı. /clear yazarak açabilirsin.',
    busy: 'Claude çalışıyor. Bitince tekrar dene.',
    background: 'Arka planda bir komut çalışıyor. Bitince tekrar dene.',
    draft: 'Yazı kutusunda gönderilmemiş metin var. Gönder ya da sil, sonra tekrar dene.',
    file: 'Not dosyası', history: 'Son kayıtlar', recent: 'Geçmiş', focus: '[neyi korusun]',
    event: activity({
      autoNote: 'otomatik not alındı', autoCompact: 'otomatik not + özet',
      note: 'not alındı', official: 'Claude Code otomatik özetledi', auto: 'otomatik özetlendi',
      compacted: 'not alındı, özetlendi', cleared: 'not alındı, yeni oturum açıldı',
      skipped: 'yapılmadı', busy: 'yapılmadı, Claude çalışıyordu', changed: 'yapılmadı, oturum değişti',
      notCleared: 'yeni oturum açılmadı', engine: 'yapılmadı, Claude Code özetledi',
      failed: 'hata oldu', noteFailed: 'not alınamadı',
    }),
    brief: activity({
      autoNote: 'oto not', autoCompact: 'oto not + özet',
      note: 'not alındı', official: 'oto özet', auto: 'oto özet', compacted: 'not + özet', cleared: 'not + yeni oturum',
      skipped: 'yapılmadı', busy: 'yapılmadı', changed: 'yapılmadı', notCleared: 'yeni oturum açılmadı',
      engine: 'yapılmadı', failed: 'hata', noteFailed: 'not alınamadı',
    }),
    commands: {
      stopover: 'Durumu ve son kayıtları göster',
      'stopover-compact': 'Not al, sohbeti özetle, burada devam et',
      'stopover-handoff': 'Not al, yeni oturuma geç',
      'stopover-note': 'Sadece not al, sohbet değişmez',
    },
  },
  en: {
    context: (n: string, limit: string) => 'Context ' + n + ' / ' + limit,
    over: 'past the alert limit',
    compact: 'Compact & continue', handoff: 'Start fresh', dismiss: 'Hide',
    settings: 'Settings', contextLabel: 'Context', limitLabel: 'Alert',
    modeLabel: 'Mode', modes: { manual: 'Manual', auto: 'Auto' },
    autoEnabled: (n: string) => 'Auto: at ' + n + ' Stopover saves a note, then compacts once Claude is idle.',
    manualEnabled: 'Manual: use the buttons to save a note.',
    autoWriting: 'Stopover: past the alert limit, saving a session note.',
    autoCompacting: 'Stopover: past the alert limit. Saving a note, then compacting the conversation.',
    idleCompacting: 'Stopover: the session has been idle. Saving a note, then compacting the conversation.',
    autoDone: 'Note saved and the conversation compacted.',
    maxThreshold: (n: string) => 'This model goes up to ' + n,
    thresholdSaved: (n: string) => 'Will alert at ' + n + ' (all sessions)',
    note: 'Just save a note', writing: 'Stopover: saving a session note.',
    alreadyCompacted: 'Note saved. Claude Code compacted the conversation in the meantime.',
    reused: 'The note is up to date. Starting a fresh session.',
    saved: 'Note saved. The conversation is unchanged.',
    card: 'Stopover: saving a note first, then compacting.',
    closing: 'Stopover: saving a note first, then starting a fresh session.',
    cardFailed: 'Could not save the note. Nothing else was changed.',
    noteMissing: 'Could not create the note. Check the folder and write permissions.',
    snapshotFailed: 'Could not save a backup copy, so nothing was compacted.',
    failed: 'Could not complete the operation.', cancelled: 'Operation cancelled.',
    queued: 'Writing the note.', done: 'Note saved, conversation compacted.',
    autoCompacted: (before: string, after: string, backup: boolean) =>
      'Claude Code compacted the conversation automatically (' + before + ' → ' + after + ').' + (backup ? ' Backup copy saved.' : ''),
    clearFailed: 'Could not start a fresh session. Type /clear to do it.',
    busy: 'Claude is working. Try again when it finishes.',
    background: 'A background command is running. Try again when it finishes.',
    draft: 'There is unsent text in the prompt box. Send or clear it, then try again.',
    file: 'Note', history: 'Recent activity', recent: 'History', focus: '[focus]',
    event: activity({
      autoNote: 'note saved automatically', autoCompact: 'auto note + compact',
      note: 'note saved', official: 'Claude Code auto-compacted', auto: 'auto-compacted',
      compacted: 'note saved, compacted', cleared: 'note saved, fresh session',
      skipped: 'not done', busy: 'not done, Claude was working', changed: 'not done, session changed',
      notCleared: 'fresh session did not start', engine: 'not done, Claude Code compacted',
      failed: 'failed', noteFailed: 'note failed',
    }),
    brief: activity({
      autoNote: 'auto note', autoCompact: 'auto note + compact',
      note: 'note saved', official: 'auto compact', auto: 'auto compact', compacted: 'note + compact', cleared: 'note + fresh session',
      skipped: 'not done', busy: 'not done', changed: 'not done', notCleared: 'no fresh session',
      engine: 'not done', failed: 'failed', noteFailed: 'note failed',
    }),
    commands: {
      stopover: 'Show status and recent entries',
      'stopover-compact': 'Save a note, compact, and continue here',
      'stopover-handoff': 'Save a note and start a fresh session',
      'stopover-note': 'Just save a note; the conversation stays as it is',
    },
  },
}
