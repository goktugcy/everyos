export const dockerRecoveryTr = {
  title: "Yedekleme ve Kurtarma",
  managed: "Uygulama verileri",
  volumes: "Docker volume’ları",
  intro: "Bir kaynağı açarak yedeklerini inceleyin veya önceki bir kopyayı geri yükleyin.",
  local: "Volume yedekleri bu sunucuda ayrı tutulur. Otomatik silinmez ve uzak depoya gönderilmez.",
  appsHint:
    "Uygulama verileri EveryOS yedeklerine eklenir. Buradan geri yükleme yalnızca seçili uygulamanın verilerini değiştirir.",
  unsupported: "Harici dizinler kapsam dışı. Yerel volume’ları ayrı yedekleyebilirsiniz.",
  missing: "Kaynak artık mevcut değil.",
  last: "Son yedek",
  free: "{{size}} boş alan",
  search: "Uygulama veya volume ara",
  noResults: "Aramayla eşleşen kaynak yok.",
  noVolumes: "Yerel Docker volume’u bulunamadı.",
  noCopies: "Henüz yedek yok",
  checksum: "SHA-256 · {{digest}}…",
  partial: "{{count}} özel dosya atlandı.",
  ready: "Yedeklenebilir",
  active: "Kullanımda",
  activeHint:
    "Volume’u kullanan bir konteyner yeniden başlıyor veya duraklatılamıyor. Durumu düzeldiğinde listeyi yenileyin.",
  unsupportedVolume: "Korumalı konteynerler ve özel sürücü ayarları desteklenmez.",
  backUp: "Yedekle",
  backupVolume: "Volume’u yedekle",
  createHint:
    "Bu volume’un verileri sıkıştırılıp doğrulanacak. İmajlar ve Compose dosyaları dahil edilmez.",
  size: "Yaklaşık {{size}}",
  pauseTitle: "Bu konteynerler kısa süre duraklatılacak:",
  pauseHint:
    "Veriler okunurken yanıt vermezler; okuma bitince kapanmadan kaldıkları yerden devam ederler. Süre volume’un boyutuna bağlıdır, işlemi iptal edebilirsiniz.",
  pauseConfirm: "Konteynerlerin duraklatılmasını onaylıyorum.",
  runningPaused:
    "{{name}} yedekleniyor. {{containers}} veriler okunurken yanıt vermez, ardından kendiliğinden devam eder.",
  cancel: "Yedeklemeyi iptal et",
  restoreVolume: "Yeni volume’a geri yükle",
  newName: "Yeni volume adı",
  restoreHint:
    "Arşiv doğrulandıktan sonra yeni bir yerel volume oluşturulur. Mevcut veriler değişmez. Yeni volume’u kullanmak için ilgili konteynere ayrıca bağlayın.",
  validate:
    "Harf veya rakamla başlayın. Yalnızca İngilizce harf, rakam, nokta, tire ve alt çizgi kullanın.",
  deleteTitle: "Volume yedeğini sil",
  deleteHint: "Yalnızca seçili yedek kalıcı olarak silinir. Docker volume’u korunur.",
  confirm: "Bu işlemi onaylıyorum.",
  restoreApp:
    "Sadece {{name}} uygulamasının mevcut verileri değiştirilecek. Çalışıyorsa uygulama kısa süreliğine durdurulacak.",
  running: "İşlem sürüyor. Docker penceresini kapatabilirsiniz.",
  created: "{{name}} yedeklendi ve doğrulandı.",
  restored: "{{name}} oluşturuldu. Kullanmak için konteynerinize bağlayın.",
  appRestored: "Uygulama verileri geri yüklendi.",
  verified: "Arşivin boyutu ve SHA-256 değeri doğrulandı.",
  deleted: "Volume yedeği silindi.",
  unreadable: "{{count}} yedeğin kaydı okunamadı.",
  incomplete: "İşlem yeni bir volume oluşturduysa bağlamadan önce içeriğini kontrol edin.",
  errors: {
    "in-use":
      "Volume’u kullanan konteynerlerin durumu değişti, yedek alınmadı. Listeyi yenileyip tekrar deneyin.",
    unsupported: "Bu volume veya bağlı bir konteyner yedeklemeye uygun değil.",
    exists: "Bu ad zaten kullanımda. Farklı bir volume adı girin.",
    unavailable: "Volume veya yedek artık erişilebilir değil.",
    space: "Yeterli boş alan yok.",
    integrity: "Arşiv doğrulanamadı. Geri yükleme yapılmadı.",
    limit: "500 yedek sınırına ulaşıldı. Önce eski bir yedeği silin.",
    "no-image": "Aktarım için volume tanımlamayan bir yerel Docker imajı gerekli.",
    paused:
      "Duraklatılan bir konteyner devam ettirilemedi. EveryOS denemeyi sürdürüyor; Konteynerler sekmesinden durumunu kontrol edin.",
    cancelled: "Yedekleme iptal edildi, yedek oluşturulmadı.",
    failed: "İşlem tamamlanamadı. Docker bağlantısını ve depolama alanını kontrol edin.",
  },
};

export const dockerRecoveryEn = {
  title: "Backup & Recovery",
  managed: "App data",
  volumes: "Docker volumes",
  intro: "Expand a source to inspect its backups or recover an earlier copy.",
  local:
    "Volume backups stay on this host in separate storage. They have no automatic retention or off-site copy.",
  appsHint:
    "App data is included in EveryOS backups. Restoring here replaces only the selected app’s data.",
  unsupported: "External directories are excluded. Back up local volumes separately.",
  missing: "The source no longer exists.",
  last: "Last backup",
  free: "{{size}} free",
  search: "Search apps or volumes",
  noResults: "No matching sources.",
  noVolumes: "No local Docker volumes found.",
  noCopies: "No backups yet",
  checksum: "SHA-256 · {{digest}}…",
  partial: "Skipped {{count}} special files.",
  ready: "Ready to back up",
  active: "In use",
  activeHint:
    "A container using this volume is restarting or cannot be paused. Refresh once its state has settled.",
  unsupportedVolume: "Requires a local volume without driver options or protected containers.",
  backUp: "Back up",
  backupVolume: "Back up volume",
  createHint:
    "The volume data will be compressed and verified. Images and Compose files are excluded.",
  size: "About {{size}}",
  pauseTitle: "These containers will be paused briefly:",
  pauseHint:
    "They do not respond while the data is being read, then continue where they left off without a restart. The time depends on the size of the volume, and you can cancel.",
  pauseConfirm: "I agree to pause these containers.",
  runningPaused:
    "Backing up {{name}}. {{containers}} will not respond while the data is being read, then continue on their own.",
  cancel: "Cancel backup",
  restoreVolume: "Restore to a new volume",
  newName: "New volume name",
  restoreHint:
    "After verification, a new local volume is created. Existing data is preserved. Attach the new volume to the relevant container to use it.",
  validate:
    "Start with a letter or digit. Use only ASCII letters, numbers, dots, dashes and underscores.",
  deleteTitle: "Delete volume backup",
  deleteHint: "This permanently deletes only the selected backup. The Docker volume is preserved.",
  confirm: "I confirm this action.",
  restoreApp:
    "Only the current data of {{name}} will be replaced. The app will stop briefly if running.",
  running: "Operation in progress. You can close Docker.",
  created: "{{name}} was backed up and verified.",
  restored: "{{name}} was created. Attach it to a container to use it.",
  appRestored: "App data restored.",
  verified: "The archive size and SHA-256 checksum match.",
  deleted: "Volume backup deleted.",
  unreadable: "Could not read {{count}} backup records.",
  incomplete: "If a new volume was created, check its contents before attaching it.",
  errors: {
    "in-use":
      "The containers using this volume changed state, so no backup was made. Refresh the list and try again.",
    unsupported: "This volume or an attached container is ineligible.",
    exists: "The name is already in use. Choose another volume name.",
    unavailable: "The volume or backup is no longer available.",
    space: "There is not enough free space.",
    integrity: "The archive failed verification. No restore was performed.",
    limit: "The 500 backup limit was reached. Delete an older backup first.",
    "no-image": "Transfers require a local Docker image with no declared volumes.",
    paused:
      "A paused container could not be resumed. EveryOS keeps trying; check its state in the Containers tab.",
    cancelled: "The backup was cancelled and nothing was saved.",
    failed: "The operation failed. Check the Docker connection and available storage.",
  },
};
