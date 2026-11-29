export const diskUtilityTr = {
  title: "Disk İzlencesi",
  devices: "Fiziksel diskler",
  tableNames: { gpt: "GPT", dos: "MBR" },
  benchmarkResult: "{{rate}}/sn · {{iops}} IOPS",
  ntfsChkdsk:
    "NTFS boyutu değiştirildi. Diski kullanmadan veya tekrar boyutlandırmadan önce Windows üzerinde chkdsk çalıştır.",
  limitations: {
    "family-read-only":
      "Bu diskte salt okunur bir bölüm var; diske ve bölümlerine yazma işlemleri kapalı.",
    "ntfs-check-required":
      "NTFS denetimi gerekli; boyutlandırma kullanılamıyor. Windows üzerinde chkdsk çalıştır.",
    "ambiguous-uuid":
      "Başka bir disk aynı dosya sistemi kimliğini kullanıyor. Yanlış diski bağlamamak için mount işlemleri kapalı.",
  },
  reasons: {
    "mount-recovery-required":
      "Önceki disk ayırma işleminin durduğu doğrulanana kadar yeni disk işlemleri bekletiliyor. Agent ve systemd durumunu kontrol et.",
    "linux-required": "Disk yönetimi Linux üzerinde kullanılabilir.",
    "root-required": "Disk yönetimi için ayrıcalıklı agent gerekir.",
    "development-mode": "Disk değiştirme işlemleri geliştirme kipinde kapalıdır.",
    "sanitize-recovery-required":
      "Donanımsal silme durumu doğrulanana kadar yeni işlemler engelleniyor. Cihazı ve gücü bağlı tut.",
    "storage-protection-unknown":
      "Sistem veya Docker depolamasının fiziksel diskleri doğrulanamadı; işlemler güvenlik için kapalı.",
    "isolation-required":
      "Güvenli yazma için Linux device-mapper desteği ve dmsetup gerekir. Desteklenen salt okunur işlemler kullanılabilir.",
  },
  refresh: "Yenile",
  noDevices: "Fiziksel disk bulunamadı.",
  unavailable:
    "Disk yönetimi bu host üzerinde kullanılamıyor. Üretim kipinde, ayrıcalıklı Linux agent gerekir.",
  permission:
    "Disk değiştirmek için yöneticinin storage:disks.manage yetkisini bu uygulamaya vermesi gerekir. İşlemler ayrıca bağlı Linux hesabı ve sudo yetkilendirmesi ister.",
  readOnly: "Salt okunur",
  writeProtected: "Yazma korumalı",
  writeProtectedHint:
    "Cihaz düzeyindeki yazma koruması yazılımla kaldırılmaz. Diskin, adaptörün veya kart okuyucunun fiziksel kilidini ve cihaz sağlığını kontrol et.",
  mountWritable: "Yazılabilir olarak bağla",
  unmountExternal: "Harici bağı ayır",
  formatMounted:
    "Biçimlendirmeden önce bu fiziksel diskin bağları ayrılacak: {{mounts}}. Açık dosyaları kapat; kullanımda olan bağlar zorla ayrılmaz.",
  writableHint:
    "Disk güvenle ayrılıp Linux hesabınla EveryOS dizinine yeniden bağlanır. Donanım koruması ve mevcut Unix dosya sahiplikleri değiştirilmez. Dosya sistemi yazmaya izin vermezse işlem hata verir.",
  protected: "Korunan disk",
  busy: "Kullanımda",
  free: "Boş alan",
  wholeDisk: "Diskin tamamı",
  device: "Aygıt",
  model: "Model",
  serial: "Seri numarası",
  capacity: "Kapasite",
  table: "Partition tablosu",
  filesystem: "Dosya sistemi",
  label: "Disk etiketi",
  unknown: "Bilinmiyor",
  none: "Yok",
  mounted: "Bağlı",
  offline: "Bağlı değil",
  actions: "İşlem",
  source: "Kaynak",
  target: "Hedef",
  startMiB: "Başlangıç (MiB)",
  sizeMiB: "Boyut (MiB)",
  persistent: "Her takıldığında ve açılışta bağla",
  imageName: "İmaj adı",
  image: "Disk imajı",
  noImages: "Uyumlu disk imajı yok.",
  execute: "İşlemi gözden geçir",
  cancel: "İptal et",
  details: "İşlem ayrıntıları",
  jobs: "İşlemler",
  dependency: "Bağımlılık",
  dependencies: "Sistem bağımlılıkları",
  installed: "Kurulu",
  missing: "Eksik",
  install: "Kur",
  health: "SMART ve sağlık",
  healthRefresh: "Sağlığı oku",
  healthy: "Sağlıklı",
  unhealthy: "Sağlık uyarısı",
  smartUnavailable: "Bu cihaz veya bağlantı SMART bilgisi sunmuyor.",
  temperature: "Sıcaklık",
  hours: "Çalışma saati",
  wear: "Kullanılmış ömür",
  mediaErrors: "Medya hataları",
  partial:
    "İşlem tamamlanmadı; hedefteki veriler kısmen değişmiş olabilir. Hedefi kullanmadan önce doğrula.",
  progressUnknown: "Araç yüzde bildirmiyor; geçen süre ve işlem aşaması canlı gösterilir.",
  elapsed: "Geçen süre: {{seconds}} sn",
  bytes: "{{done}} / {{total}}",
  cache:
    "Salt okunur test: ardışık okuma ve rastgele 4 KiB okuma. Ölçümler işletim sistemi önbelleğini içerir; diske veri yazılmaz.",
  vault:
    "İmajlar agent'ın root kullanıcısına ait imaj kasasında saklanır. Geri yüklemeden önce SHA-256 doğrulanır. Ham imajlar hassas dosyaların tamamını içerebilir.",
  noActions: "Bu hedefin mevcut durumu için desteklenen değiştirme işlemi yok.",
  confirmTitle: "Disk işlemini onayla",
  confirmBody:
    "{{app}}, {{action}} işlemini yapmak istiyor. Hedef: {{target}}. Kapasite: {{size}}. Model/seri: {{identity}}.",
  destructive:
    "Bu işlem veri kaybına yol açabilir ve geri alınamaz. Doğru hedefi seçtiğini ve gerekli yedeği aldığını doğrula. İşlem sürerken cihazı veya gücü ayırma.",
  typeTarget: "Hedefi doğrulamak için şu metni aynen yaz: {{confirmation}}",
  confirm: "Doğrulanmış hedefte başlat",
  cancelled: "Hedef doğrulaması tamamlanmadı.",
  formatNames: {
    ext4: "EXT4",
    exfat: "exFAT",
    vfat: "FAT32",
    ntfs: "NTFS",
    xfs: "XFS",
    btrfs: "Btrfs",
  },
  states: {
    running: "Çalışıyor",
    succeeded: "Tamamlandı",
    warning: "Uyarıyla tamamlandı",
    failed: "Başarısız",
    cancelled: "İptal edildi",
    interrupted: "Yarıda kaldı",
  },
  operation: {
    format: "Biçimlendir",
    "partition-create": "Partition oluştur",
    "partition-delete": "Partition sil",
    "partition-resize": "Partition boyutlandır",
    table: "Partition tablosu oluştur",
    mount: "Bağla",
    unmount: "Ayır ve kalıcı bağı kaldır",
    check: "Dosya sistemini kontrol et",
    repair: "Dosya sistemini onar",
    benchmark: "Okuma performansını ölç",
    clone: "Disk / partition klonla",
    "image-create": "İmaj oluştur",
    "image-restore": "İmajı geri yükle",
    erase: "NVMe güvenli blok silme",
    label: "Etiketi değiştir",
    eject: "Güvenle çıkar",
    install: "Bağımlılık kur",
  },
  warnings: {
    "unmount-family":
      "Bu fiziksel diskteki tüm bağlı bölümler biçimlendirmeden önce ayrılır. Açık dosyaları ve bu diski kullanan uygulamaları kapat. Kullanımdaki bağlar zorla ayrılmaz.",
    "read-write-mount":
      "Mevcut bağ güvenle ayrılır ve yazılabilir bağlama istenir. Donanım koruması, dosya sistemi güvenlik kontrolleri ve mevcut Unix dosya sahiplikleri değiştirilmez.",
    "mount-location-changes":
      "Disk, bağlı Linux hesabınla EveryOS'un disk dizinine bağlanır; önceki harici bağ yolu kullanılmaz. Harici fstab ve servis ayarları değiştirilmez.",
    "external-unmount":
      "Harici bağ normal biçimde ayrılır. Kullanılan dosyalar varsa işlem durur; kalıcı harici bağ ayarları silinmez.",
    "data-loss": "Hedefteki veriler değişir veya silinir.",
    "backup-required": "Gerekli verilerin yedeğini al.",
    "interruption-may-damage": "Kesinti hedefi kullanılamaz hale getirebilir.",
    "read-only-cache-inclusive": "Önbellek dahil, salt okunur ölçüm.",
    "controller-wide-sanitize": "NVMe kontrolcüsünün tamamında güvenli blok silme uygulanır.",
    "cannot-cancel": "Donanıma başladıktan sonra iptal edilemez.",
    "keep-power-connected": "Gücü ve cihazı bağlı tut.",
    "ntfs-limited-check":
      "Linux üzerindeki NTFS kontrolü sınırlıdır; Windows chkdsk yerine geçmez.",
    "image-vault-root-owned": "İmaj root kullanıcısına ait kasada saklanır.",
  },
  error: {
    DISK_MOUNT_WORKER_PENDING:
      "Disk ayırma işleminin durduğu doğrulanamadı. İşlemler güvenlik için bekletiliyor; systemd/agent durumunu kontrol et.",
    DISK_READ_ONLY:
      "Dosya sistemi salt okunur kaldı. Disk sağlığını ve dosya sistemi hatalarını kontrol et; koruma zorla kaldırılmaz.",
    DISK_MOUNT_FAILED:
      "Disk bağlanamadı. Dosya sistemi ve sürücü desteğini, disk sağlığını ve agent erişimini kontrol et.",
    DISK_MOUNT_CHANGED:
      "Diskin bağları veya koruma durumu değişti. İşlem durduruldu; hedefi yeniden gözden geçir.",
    DISK_MOUNT_UNSUPPORTED:
      "Bu bağ güvenle ayrılamıyor. İç içe bağları ve bind/subvolume bağlarını sistem yöneticisiyle kontrol et.",
    DISK_UNMOUNT_BUSY:
      "Disk ayrılamadı. Açık dosyaları ve diski kullanan uygulamaları kapatıp yeniden dene. Bazı bağlar ayrılmış olabilir; biçimlendirme başlamadı.",
    DISK_ISOLATION_FAILED:
      "Disk özel erişim için ayrılamadı. Başka bir uygulamanın diski kullanmadığını doğrula.",
    DISK_ISOLATION_UNSAFE: "Diskin güvenli işlem kimliği doğrulanamadı.",
    DISK_IO_ERROR: "Disk bir okuma/yazma hatası bildirdi. Bağlantıyı ve disk sağlığını kontrol et.",
    DISK_PERMISSION_DENIED: "Erişim reddedildi. Agent'ın cihaz erişimini kontrol et.",
    DISK_TOOL_START_FAILED: "Gerekli sistem aracı başlatılamadı.",
    DISK_TARGET_CHANGED:
      "Cihaz çıkarıldı veya kimliği değişti. Listeyi yenileyip hedefi yeniden seç.",
    DISK_PROTECTED: "Sistem veya Docker depolaması içeren bu disk korunuyor.",
    DISK_WRITE_PROTECTED: "Donanım/aygıt yazma koruması etkin; aşılamaz.",
    DISK_BUSY: "Disk kullanılıyor veya başka bir disk işlemi sürüyor.",
    DISK_OPERATION_UNSUPPORTED:
      "İşlem bu cihaz, dosya sistemi veya kurulu araçlarla desteklenmiyor.",
    DISK_PLAN_STALE: "Cihaz durumu değişti. Yeni bir işlem planı oluştur.",
    DISK_PLAN_EXPIRED: "İşlem planının süresi doldu. Yeniden gözden geçir.",
    DISK_CONFIRMATION_REQUIRED: "Hedef doğrulaması ve açık onay gerekli.",
    DISK_DEPENDENCY_MISSING: "Gerekli sistem aracı kurulu değil.",
    DISK_DEPENDENCY_UNSUPPORTED: "Bu bağımlılık bu host üzerinde kurulamıyor.",
    DISK_FILESYSTEM_UNSUPPORTED: "Bu dosya sistemi desteklenmiyor.",
    DISK_LABEL_INVALID: "Etiket bu dosya sisteminin uzunluk veya karakter sınırına uymuyor.",
    DISK_PARTITION_LAYOUT_INVALID:
      "Partition aralığı geçersiz, başka bir partition ile çakışıyor veya disk sınırını aşıyor.",
    DISK_RESIZE_TOO_SMALL: "İstenen boyut dosya sisteminin güvenli alt sınırından küçük.",
    DISK_CLONE_TARGET_INVALID:
      "Kaynak ve hedef farklı fiziksel disklerde, aynı türde ve yeterli kapasitede olmalı; kaynak bağlı olmamalı.",
    DISK_IMAGE_TARGET_INVALID: "İmajın türü veya boyutu hedefle uyumlu değil.",
    DISK_IMAGE_CHECKSUM_FAILED: "İmajın SHA-256 doğrulaması başarısız; hedefe yazılmadı.",
    DISK_IMAGE_INVALID: "İmaj dosyası eksik veya değişmiş.",
    DISK_IMAGE_SPACE_REQUIRED: "İmaj kasasında yeterli boş alan yok.",
    DISK_IMAGE_LIMIT: "İmaj kasasının sınırına ulaşıldı.",
    DISK_CANNOT_CANCEL: "Bu aşama güvenle iptal edilemiyor. Gücü ve cihazı bağlı tut.",
    DISK_OPERATION_INTERRUPTED:
      "Agent durduğu için işlem yarıda kaldı. Otomatik olarak yeniden başlatılmaz.",
    DISK_TOOL_FAILED:
      "Sistem aracı işlemi tamamlayamadı. Ayrıntılardaki gerçek araç çıktısını incele.",
    DISK_OPERATION_FAILED: "Disk işlemi tamamlanamadı.",
    DISK_OPERATION_TIMEOUT: "Sistem aracı zaman aşımına uğradı; hedef kısmen değişmiş olabilir.",
    DISK_SANITIZE_FAILED: "Kontrolcü güvenli silmenin başarısız olduğunu bildirdi.",
    DISK_SANITIZE_STATUS_UNKNOWN:
      "Donanımsal silme durumu doğrulanamadı. Yeni yazma işlemleri engellendi; cihazı ve gücü bağlı tut.",
    DISK_HOST_UNAVAILABLE: "Disk işlemleri için üretim kipinde ayrıcalıklı Linux agent gerekir.",
    DISK_DEPENDENCY_INSTALL_FAILED: "Bağımlılık kurulamadı veya kurulum doğrulanamadı.",
    DISK_PACKAGE_MANAGER_BUSY: "Sistem paket yöneticisi şu an başka bir işlem yapıyor.",
    DISK_SOURCE_TRUNCATED: "Kaynak beklenenden önce sona erdi; hedef eksik olabilir.",
    DISK_WRITE_FAILED: "Hedefe yazılamadı; hedef eksik olabilir.",
    DISK_READ_FAILED: "Cihaz okunamadı.",
    DISK_CANCELLED: "İşlem iptal edildi.",
    LINUX_SUDO_REQUIRED:
      "EveryOS hesap ayarlarından bağlı Linux hesabı için sudo yetkilendirmesini aç.",
    LINUX_ACCOUNT_REQUIRED: "Önce EveryOS hesap ayarlarından Linux hesabını bağla.",
  },
};
type Strings<T> = T extends string ? string : { [K in keyof T]: Strings<T[K]> };
export const diskUtilityEn: Strings<typeof diskUtilityTr> = {
  title: "Disk Utility",
  devices: "Physical disks",
  tableNames: { gpt: "GPT", dos: "MBR" },
  benchmarkResult: "{{rate}}/s · {{iops}} IOPS",
  ntfsChkdsk: "NTFS was resized. Run Windows chkdsk before using or resizing the disk again.",
  limitations: {
    "family-read-only":
      "A volume on this disk is read-only; writes to this disk and its partitions are disabled.",
    "ntfs-check-required": "NTFS needs checking; resizing is unavailable. Run Windows chkdsk.",
    "ambiguous-uuid":
      "Another disk has the same file system UUID. Mount operations are disabled to avoid mounting the wrong disk.",
  },
  reasons: {
    "mount-recovery-required":
      "New disk operations wait until the previous unmount worker is confirmed stopped. Check the agent and systemd state.",
    "linux-required": "Disk management is available on Linux.",
    "root-required": "Disk management requires the privileged agent.",
    "development-mode": "Disk modifications are disabled in development mode.",
    "sanitize-recovery-required":
      "New operations are blocked until hardware erase status is verified. Keep the device and power connected.",
    "storage-protection-unknown":
      "Physical providers for system or Docker storage could not be verified; operations are disabled for safety.",
    "isolation-required":
      "Safe writes require Linux device-mapper support and dmsetup. Supported read-only operations remain available.",
  },
  refresh: "Refresh",
  noDevices: "No physical disks found.",
  unavailable:
    "Disk management is unavailable on this host. A privileged Linux agent in production mode is required.",
  permission:
    "An administrator must grant storage:disks.manage to this app. Operations also require a linked Linux account with sudo authorization.",
  readOnly: "Read Only",
  writeProtected: "Write Protected",
  writeProtectedHint:
    "Device write protection is never cleared by software. Check the physical lock on the drive, adapter or card reader, and the device's health.",
  mountWritable: "Mount writable",
  unmountExternal: "Unmount external volume",
  formatMounted:
    "These mounts on the physical disk will be unmounted before formatting: {{mounts}}. Close open files; busy mounts are never forced.",
  writableHint:
    "The disk is safely unmounted and mounted in the EveryOS directory for your linked Linux account. Hardware protection and existing Unix file ownership remain unchanged. Filesystem write restrictions cause an error.",
  protected: "Protected disk",
  busy: "In use",
  free: "Free space",
  wholeDisk: "Whole disk",
  device: "Device",
  model: "Model",
  serial: "Serial number",
  capacity: "Capacity",
  table: "Partition table",
  filesystem: "File system",
  label: "Disk label",
  unknown: "Unknown",
  none: "None",
  mounted: "Mounted",
  offline: "Not mounted",
  actions: "Operation",
  source: "Source",
  target: "Target",
  startMiB: "Start (MiB)",
  sizeMiB: "Size (MiB)",
  persistent: "Mount whenever connected and at startup",
  imageName: "Image name",
  image: "Disk image",
  noImages: "No compatible disk images.",
  execute: "Review operation",
  cancel: "Cancel",
  details: "Operation details",
  jobs: "Operations",
  dependency: "Dependency",
  dependencies: "System dependencies",
  installed: "Installed",
  missing: "Missing",
  install: "Install",
  health: "SMART and health",
  healthRefresh: "Read health",
  healthy: "Healthy",
  unhealthy: "Health warning",
  smartUnavailable: "This device or connection does not expose SMART information.",
  temperature: "Temperature",
  hours: "Power-on hours",
  wear: "Lifetime used",
  mediaErrors: "Media errors",
  partial:
    "The operation did not finish; target data may be partially changed. Verify the target before using it.",
  progressUnknown:
    "The tool does not report a percentage; elapsed time and the current stage are live.",
  elapsed: "Elapsed: {{seconds}} s",
  bytes: "{{done}} / {{total}}",
  cache:
    "Read-only test: sequential reads and random 4 KiB reads. Measurements include the OS cache; no data is written to the disk.",
  vault:
    "Images are stored in the agent's root-owned image vault. SHA-256 is verified before restoration. Raw images can contain all sensitive files.",
  noActions: "No supported modification operation is available for this target's current state.",
  confirmTitle: "Confirm disk operation",
  confirmBody:
    "{{app}} requests {{action}}. Target: {{target}}. Capacity: {{size}}. Model/serial: {{identity}}.",
  destructive:
    "This operation can cause irreversible data loss. Verify the target and your backup. Keep the device and its power connected while the operation runs.",
  typeTarget: "Type this exact text to verify the target: {{confirmation}}",
  confirm: "Start on verified target",
  cancelled: "Target verification was not completed.",
  formatNames: {
    ext4: "EXT4",
    exfat: "exFAT",
    vfat: "FAT32",
    ntfs: "NTFS",
    xfs: "XFS",
    btrfs: "Btrfs",
  },
  states: {
    running: "Running",
    succeeded: "Completed",
    warning: "Completed with warnings",
    failed: "Failed",
    cancelled: "Cancelled",
    interrupted: "Interrupted",
  },
  operation: {
    format: "Format",
    "partition-create": "Create partition",
    "partition-delete": "Delete partition",
    "partition-resize": "Resize partition",
    table: "Create partition table",
    mount: "Mount",
    unmount: "Unmount and forget",
    check: "Check file system",
    repair: "Repair file system",
    benchmark: "Measure read performance",
    clone: "Clone disk / partition",
    "image-create": "Create image",
    "image-restore": "Restore image",
    erase: "NVMe secure block erase",
    label: "Change label",
    eject: "Eject safely",
    install: "Install dependency",
  },
  warnings: {
    "unmount-family":
      "All mounted volumes on this physical disk are unmounted before formatting. Close files and applications using this disk. Busy mounts are never forced.",
    "read-write-mount":
      "The current mount is safely unmounted and a writable mount is requested. Hardware protection, filesystem safety checks and existing Unix file ownership remain unchanged.",
    "mount-location-changes":
      "The disk is mounted in the EveryOS disk directory for your linked Linux account; the previous external path is not retained. External fstab and service settings are not changed.",
    "external-unmount":
      "The external volume is normally unmounted. Open files stop the operation; persistent external mount settings are not removed.",
    "data-loss": "Target data will change or be erased.",
    "backup-required": "Back up the data you need.",
    "interruption-may-damage": "Interruption can leave the target unusable.",
    "read-only-cache-inclusive": "Read-only measurements include the OS cache.",
    "controller-wide-sanitize": "Secure block erase affects the entire NVMe controller.",
    "cannot-cancel": "Hardware erasure cannot be cancelled once started.",
    "keep-power-connected": "Keep power and the device connected.",
    "ntfs-limited-check": "Linux NTFS checks are limited; they do not replace Windows chkdsk.",
    "image-vault-root-owned": "The image is stored in the root-owned vault.",
  },
  error: {
    DISK_MOUNT_WORKER_PENDING:
      "The unmount worker could not be confirmed stopped. Disk operations are held for safety; check systemd and agent state.",
    DISK_READ_ONLY:
      "The filesystem remained read-only. Check disk health and filesystem errors; protection is never forced off.",
    DISK_MOUNT_FAILED:
      "The disk could not be mounted. Check filesystem and driver support, disk health and agent access.",
    DISK_MOUNT_CHANGED:
      "The disk's mounts or protection changed. The operation stopped; review the target again.",
    DISK_MOUNT_UNSUPPORTED:
      "This mount cannot be safely unmounted. Ask the system administrator to check nested, bind or subvolume mounts.",
    DISK_UNMOUNT_BUSY:
      "The disk could not be unmounted. Close open files and applications using it, then retry. Some mounts may already be unmounted; formatting did not start.",
    DISK_ISOLATION_FAILED:
      "Exclusive disk isolation failed. Check whether another application is using the disk.",
    DISK_ISOLATION_UNSAFE: "The disk's safe operation identity could not be verified.",
    DISK_IO_ERROR: "The disk reported an I/O error. Check its connection and health.",
    DISK_PERMISSION_DENIED: "Permission Denied. Check the agent's device access.",
    DISK_TOOL_START_FAILED: "A required system tool could not be started.",
    DISK_TARGET_CHANGED:
      "The device was removed or its identity changed. Refresh and select it again.",
    DISK_PROTECTED: "This disk contains protected system or Docker storage.",
    DISK_WRITE_PROTECTED: "Device write protection is active and cannot be bypassed.",
    DISK_BUSY: "The disk is in use or another disk operation is running.",
    DISK_OPERATION_UNSUPPORTED:
      "The device, file system or installed tools do not support this operation.",
    DISK_PLAN_STALE: "The device state changed. Prepare a new operation plan.",
    DISK_PLAN_EXPIRED: "The operation plan expired. Review it again.",
    DISK_CONFIRMATION_REQUIRED: "Explicit consent and target verification are required.",
    DISK_DEPENDENCY_MISSING: "A required system tool is not installed.",
    DISK_DEPENDENCY_UNSUPPORTED: "This dependency cannot be installed on this host.",
    DISK_FILESYSTEM_UNSUPPORTED: "This file system is unsupported.",
    DISK_LABEL_INVALID: "The label exceeds this file system's length or character limits.",
    DISK_PARTITION_LAYOUT_INVALID:
      "The partition range is invalid, overlaps another partition or exceeds disk bounds.",
    DISK_RESIZE_TOO_SMALL: "The requested size is below the file system's safe minimum.",
    DISK_CLONE_TARGET_INVALID:
      "Source and target must be on different physical disks, have matching types and sufficient capacity; the source must be unmounted.",
    DISK_IMAGE_TARGET_INVALID: "The image type or size does not match the target.",
    DISK_IMAGE_CHECKSUM_FAILED: "Image SHA-256 verification failed; no target data was written.",
    DISK_IMAGE_INVALID: "The image file is missing or changed.",
    DISK_IMAGE_SPACE_REQUIRED: "The image vault has insufficient free space.",
    DISK_IMAGE_LIMIT: "The image vault limit has been reached.",
    DISK_CANNOT_CANCEL:
      "This stage cannot be cancelled safely. Keep the device and power connected.",
    DISK_OPERATION_INTERRUPTED:
      "The agent stopped and the operation was interrupted. It is not restarted automatically.",
    DISK_TOOL_FAILED: "The system tool could not finish. Inspect its actual output in the details.",
    DISK_OPERATION_FAILED: "The disk operation did not complete.",
    DISK_OPERATION_TIMEOUT: "The system tool timed out; target data may be partially changed.",
    DISK_SANITIZE_FAILED: "The controller reported secure erase failure.",
    DISK_SANITIZE_STATUS_UNKNOWN:
      "Hardware erase status cannot be verified. New writes are blocked; keep the device and power connected.",
    DISK_HOST_UNAVAILABLE: "Disk operations require a privileged Linux agent in production mode.",
    DISK_DEPENDENCY_INSTALL_FAILED: "Dependency installation failed or could not be verified.",
    DISK_PACKAGE_MANAGER_BUSY: "The system package manager is busy.",
    DISK_SOURCE_TRUNCATED: "The source ended early; the target may be incomplete.",
    DISK_WRITE_FAILED: "The target could not be written; it may be incomplete.",
    DISK_READ_FAILED: "The device could not be read.",
    DISK_CANCELLED: "The operation was cancelled.",
    LINUX_SUDO_REQUIRED:
      "Authorize sudo for your linked Linux account in EveryOS account settings.",
    LINUX_ACCOUNT_REQUIRED: "Link your Linux account in EveryOS account settings first.",
  },
};
