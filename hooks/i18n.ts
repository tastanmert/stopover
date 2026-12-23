export type Language = 'tr' | 'en'

function activity(labels: {
  note: string; autoNote: string; autoCompact: string; official: string; auto: string; compacted: string; cleared: string
  skipped: string; busy: string; changed: string; notCleared: string; engine: string
  failed: string; noteFailed: string; unchanged: string; deferred?: string
}) {
  return (kind: unknown, result: string) => {
    if (result.startsWith('deferred:')) return labels.deferred
    if (kind === 'auto-compact' && result === 'compacted:in-turn') return labels.auto
    if (kind === 'auto-compact' && result === 'compacted:summarizer') return labels.autoCompact
    if (kind === 'auto-note' && (result === 'saved:note' || result === 'saved:fresh-card')) return labels.autoNote
    if (result === 'saved:unchanged') return labels.unchanged
    if (result === 'saved:note' || result === 'saved:engine-compacted') return labels.note
    if (result === 'compacted' || result.startsWith('compacted:')) {
      if (kind === 'official') return labels.official
      return kind === 'auto' ? labels.auto : labels.compacted
    }
    if (result === 'cleared') return labels.cleared
    if (result === 'skipped:blocked') return labels.busy
    if (result === 'skipped:session-changed') return labels.changed
    if (result === 'waiting:handoff' || result === 'skipped:handoff-not-cleared') return labels.notCleared
    if (result === 'skipped:engine-compacted') return labels.engine
    if (result.startsWith('skipped:')) return labels.skipped
    if (result.startsWith('failed:')) return kind === 'note' || kind === 'auto-note' ? labels.noteFailed : labels.failed
  }
}

export const messages = {
  tr: {
    grep: 'Eksik ayrıntıyı tahmin etme, bu dosyada Grep ile ara.',
    cardsDisabled: 'Oturum notu için /config içinde handoffCards ayarını aç.',
    cardsUpgrade: 'Stopover 2.0: oturum kartları artık varsayılan olarak kapalı. /stopover-handoff ve Yeni oturuma geç için /config içinde handoffCards ayarını aç.',
    compacted: 'özetlendi',
    snapshotDone: (path: string) => path ? 'Sohbet özetlendi. Yedek ' + path + ' dosyasında.' : 'Sohbet özetlendi. Yedek alınamadı.',
    modeSaved: { manual: 'Elle özetleme seçildi.', auto: 'Otomatik özetleme seçildi.' },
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
    maxThreshold: (n: string) => 'Bu model en fazla ' + n + ' alıyor',
    invalidHandoffFile: "handoffFile geçersiz. Varsayılan proje notu kullanılıyor. Tam yolu tek satırda yaz.",
    noRoom: (n: string) => "Bu pencerede Stopover'a yer yok: taban " + n + ", Claude Code kendisi özetleyecek.",
    automaticThreshold: 'Otomatik',
    automaticSuffix: ' (otomatik)',
    automaticSaved: 'Otomatik eşik seçildi (tüm oturumlar)',
    largeBase: (n: string) => "Özetten sonra bağlam hâlâ " + n + ": tabanın büyük (araçlar, MCP, skill'ler).",
    thresholdSaved: (n: string) => 'Bağlam ' + n + ' olunca uyaracağım (tüm oturumlar)',
    note: 'Sadece not al', writing: 'Stopover: oturum notu alınıyor.',
    alreadyCompacted: 'Not alındı. Claude Code bu arada sohbeti kendisi özetledi.',
    reused: 'Not zaten güncel, yeni oturum açılıyor.',
    unchanged: 'Not değişmedi; önceki not duruyor.',
    saved: 'Not alındı, sohbet olduğu gibi duruyor.',
    card: 'Stopover: önce not alınıyor, sonra sohbet özetlenecek.',
    closing: 'Stopover: önce not alınıyor, sonra yeni oturum açılacak.',
    noteError: (reason: string) => 'Not doğrulanamadı: ' + reason + '. Sohbet olduğu gibi duruyor.',
    unreadable: 'dosya okunamadı', missing: 'bu oturumun bölümü bulunamadı', incomplete: 'model yanıtı yarıda kaldı',
    waiting: 'Not doğrulanamadı, yeni oturum açılmadı. Tekrar bas ya da /clear yaz; not yolu yeni oturuma taşınacak.',
    others: (titles: string, path: string) => 'Not dosyasında bu oturumun dışındaki şu bölümler de değişti: ' + titles +
      (path ? '. Önceki hali: ' + path : '. Önceki hali kaydedilemedi.'),
    backupDone: (path: string) => path ? 'Not doğrulanamadı; sohbet yedek kopyayla özetlendi. Yedek: ' + path + '.'
      : 'Not doğrulanamadı ve yedek alınamadı. Sohbet özetlendi.',
    pointerDone: (path: string) => 'Sohbet özetlendi. Transkriptin yolu ve boyutu ' + path + ' dosyasında.',
    leaseError: 'Stopover oturum kilidine erişemedi. İşlem durdu. Elle tekrar deneyebilirsin.',
    otherProcess: 'Stopover bu oturum için başka bir pencerede çalışıyor.',
    noBackup: 'Not ve yedek kaydedilemedi. Stopover sohbeti özetlemedi. Claude Code kendi sınırına ulaştığında özetleyecek.',
    gaveUp: 'Otomatik özet üç kez yapılamadı. Aralıklarla yeniden denenecek. Özetle, devam et ile elle de deneyebilirsin.',
    retryRow: (time: string) => 'Otomatik özet yapılamadı, saat ' + time + ' olunca yeniden denenecek',
    failedRow: 'Otomatik özet yapılamadı, sonraki yanıttan sonra yeniden denenecek',
    hostWait: 'Claude Code şu an eklenti isteği kabul etmiyor. Birazdan tekrar dene.',
    stoppedRow: 'Tur durduruldu, otomatik özet sonraki yanıttan sonra denenecek',
    stopped: 'Tur durduruldu. Claude Code yeni bir mesaj gelene kadar eklentinin özetlemesine izin vermiyor. Mesaj gönder ya da /compact yaz.',
    submitFailed: 'Gönderilemedi, tekrar dene.',
    skipped: (reason: string) => 'Claude Code özeti atladı: ' + reason,
    engineDone: 'Claude Code bu arada sohbeti kendisi özetledi.',
    failed: 'İşlem tamamlanamadı.', cancelled: 'İşlem iptal edildi.',
    queued: 'Not yazılıyor.', done: 'Not alındı ve sohbet özetlendi.',
    autoCompacted: (backup: boolean) =>
      'Claude Code sohbeti otomatik özetledi.' + (backup ? ' Yedek kopya alındı.' : ''),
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
      failed: 'hata oldu', noteFailed: 'not alınamadı', unchanged: 'not değişmedi', deferred: 'ertelendi',
    }),
    brief: activity({
      autoNote: 'oto not', autoCompact: 'oto not + özet',
      note: 'not alındı', official: 'oto özet', auto: 'oto özet', compacted: 'not + özet', cleared: 'not + yeni oturum',
      skipped: 'yapılmadı', busy: 'yapılmadı', changed: 'yapılmadı', notCleared: 'yeni oturum açılmadı',
      engine: 'yapılmadı', failed: 'hata', noteFailed: 'not alınamadı', unchanged: 'not değişmedi',
    }),
    commands: {
      stopover: 'Durumu ve son kayıtları göster',
      'stopover-compact': 'Sohbeti özetle ve burada devam et',
      'stopover-handoff': 'Not al, yeni oturuma geç',
      'stopover-note': 'Sadece not al, sohbet değişmez',
    },
  },
  en: {
    grep: 'Do not guess missing details. Use Grep to search this file.',
    cardsDisabled: 'Enable handoffCards in /config to use session notes.',
    cardsUpgrade: 'Stopover 2.0: session cards are now off by default. To keep /stopover-handoff and Start fresh, enable handoffCards in /config.',
    compacted: 'compacted',
    snapshotDone: (path: string) => path ? 'Conversation compacted. Snapshot saved at ' + path + '.' : 'Conversation compacted. Backup failed.',
    modeSaved: { manual: 'Manual compaction selected.', auto: 'Automatic compaction selected.' },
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
    maxThreshold: (n: string) => 'This model goes up to ' + n,
    invalidHandoffFile: 'Invalid handoffFile. Using the default project note. Enter an absolute path on one line.',
    noRoom: (n: string) => "No room for Stopover in this window. The base is " + n + ". Claude Code will compact automatically.",
    automaticThreshold: 'Auto',
    automaticSuffix: ' (auto)',
    automaticSaved: 'Automatic threshold selected (all sessions)',
    largeBase: (n: string) => 'Context is still ' + n + ' after compaction. The base is large (tools, MCP, skills).',
    thresholdSaved: (n: string) => 'Will alert at ' + n + ' (all sessions)',
    note: 'Just save a note', writing: 'Stopover: saving a session note.',
    alreadyCompacted: 'Note saved. Claude Code compacted the conversation in the meantime.',
    reused: 'The note is up to date. Starting a fresh session.',
    unchanged: 'The note did not change; the previous note is kept.',
    saved: 'Note saved. The conversation is unchanged.',
    card: 'Stopover: saving a note first, then compacting.',
    closing: 'Stopover: saving a note first, then starting a fresh session.',
    noteError: (reason: string) => 'Could not verify the note: ' + reason + '. The conversation is unchanged.',
    unreadable: 'could not read the file', missing: 'no section found for this session', incomplete: 'the model stopped mid-reply',
    waiting: 'Could not verify the note. No new session started. Try again or type /clear to carry the note path over.',
    others: (titles: string, path: string) => 'Sections outside this session also changed: ' + titles +
      (path ? '. Previous version: ' + path : '. Could not save the previous version.'),
    backupDone: (path: string) => path ? 'Could not verify the note. Compacted with the backup at ' + path + '.'
      : 'Could not verify the note or save a backup. Conversation compacted.',
    pointerDone: (path: string) => 'Conversation compacted. The transcript path and byte count are in ' + path + '.',
    leaseError: 'Stopover couldn’t access the session lease and stopped. You can retry manually.',
    otherProcess: 'Stopover is already working on this session in another window.',
    noBackup: 'Stopover couldn’t save a note or backup, so it skipped compaction. Claude Code will compact at its own limit.',
    gaveUp: 'Auto compaction failed three times. It will keep trying at longer intervals. You can also use Compact & continue.',
    retryRow: (time: string) => 'Auto compaction failed, next try at ' + time,
    failedRow: 'Auto compaction failed, next try after the next answer',
    hostWait: 'Claude Code is not accepting plugin requests right now. Try again shortly.',
    stoppedRow: 'Turn stopped, auto compaction will try again after the next answer',
    stopped: 'The turn was stopped. Claude Code blocks plugin compaction until you send a message. Send one or type /compact.',
    submitFailed: 'Could not send the request. Try again.',
    skipped: (reason: string) => 'Claude Code skipped compaction: ' + reason,
    engineDone: 'Claude Code compacted the conversation in the meantime.',
    failed: 'Could not complete the operation.', cancelled: 'Operation cancelled.',
    queued: 'Writing the note.', done: 'Note saved and the conversation compacted.',
    autoCompacted: (backup: boolean) =>
      'Claude Code compacted the conversation automatically.' + (backup ? ' Backup copy saved.' : ''),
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
      failed: 'failed', noteFailed: 'note failed', unchanged: 'note unchanged', deferred: 'postponed',
    }),
    brief: activity({
      autoNote: 'auto note', autoCompact: 'auto note + compact',
      note: 'note saved', official: 'auto compact', auto: 'auto compact', compacted: 'note + compact', cleared: 'note + fresh session',
      skipped: 'not done', busy: 'not done', changed: 'not done', notCleared: 'no fresh session',
      engine: 'not done', failed: 'failed', noteFailed: 'note failed', unchanged: 'note unchanged',
    }),
    commands: {
      stopover: 'Show status and recent entries',
      'stopover-compact': 'Compact and continue here',
      'stopover-handoff': 'Save a note and start a fresh session',
      'stopover-note': 'Just save a note; the conversation stays as it is',
    },
  },
}
