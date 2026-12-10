export const diagnosticsContact = "privacy@everyos.net";

const tr = {
  title: "EveryOS'u geliştirmeye yardım edin",
  introduction:
    "İzin verirseniz bu kurulum, EveryOS hataları ve güncelleme sonuçları hakkında teknik rapor gönderir. Beta kanalı ayrı bir tercihtir.",
  fields:
    "Raporlarda sürüm, kanal, işlemci mimarisi, Linux dağıtımı, hata kodu, EveryOS kodundaki konum, tekrar sayısı, saat bilgisi, güncelleme sonucu ve rastgele kurulum kimliği bulunabilir.",
  excluded:
    "Otomatik raporlar kullanıcı adı, dosya yolu, hata mesajı, komut çıktısı, kurulu program listesi veya sunucu adı içermez.",
  retention:
    "Cloudflare bağlantı sırasında IP adresini işler. EveryOS IP adresini rapor veritabanına yazmaz. Canlı veritabanında 90 günü aşan kayıtlar her gün silinir. Silinen kayıtlar yedeklerde sınırlı süre kalabilir.",
  rights:
    "Tercihinizi Ayarlar → Gizlilik’ten değiştirebilir ve gönderilen verilerin silinmesini isteyebilirsiniz.",
  join: "Katıl",
  decline: "Katılma",
  example: "Örnek raporu göster",
  simulated: "Örnek veri",
  status: "Otomatik hata raporlama",
  unavailable: "Otomatik hata raporlama ve yazılı geri bildirim bu sürümde kapalı.",
  pending: "Henüz seçilmedi",
  enabled: "Açık",
  disabled: "Kapalı",
  installation: "Kurulum kimliği",
  lastReports: "Gönderilen son 20 rapor",
  noReports: "Henüz otomatik rapor gönderilmedi.",
  forget: "Gönderilenleri sil ve kimliği sıfırla",
  forgetHelp:
    "Toplayıcı silmeyi onayladığında raporlar, yazılı geri bildirimler ve yerel gönderim geçmişi silinir.",
  feedback: "Geri bildirim gönder",
  feedbackHelp:
    "Kişisel bilgi, parola veya gizli içerik eklemeyin. Gönderilecek içeriği önce görebilirsiniz.",
  category: "Kategori",
  problem: "Sorun",
  suggestion: "Öneri",
  message: "Mesaj",
  includeCodes: "Son hata kodlarını ekle",
  preview: "Gönderilecek içeriği göster",
  edit: "Düzenle",
  send: "Gönder",
  sent: "Geri bildirim gönderildi.",
} as const;

const en: Record<keyof typeof tr, string> = {
  title: "Help improve EveryOS",
  introduction:
    "If you opt in, this installation sends technical reports about EveryOS errors and update outcomes. The beta channel is a separate choice.",
  fields:
    "Reports can include the version, channel, CPU architecture, Linux distribution, error code, location in EveryOS code, occurrence count, hour, update outcome, and a random installation ID.",
  excluded:
    "Automatic reports omit usernames, file paths, error messages, command output, installed software lists, and hostnames.",
  retention:
    "Cloudflare processes your IP address during the connection. EveryOS keeps it out of the report database. Records older than 90 days are deleted from the live database each day. Backups can retain deleted records for a limited time.",
  rights: "You can change your choice or request deletion in Settings → Privacy.",
  join: "Join",
  decline: "Don't join",
  example: "Show an example report",
  simulated: "Example data",
  status: "Automatic error reporting",
  unavailable: "Automatic error reporting and written feedback are disabled in this release.",
  pending: "No choice yet",
  enabled: "On",
  disabled: "Off",
  installation: "Installation ID",
  lastReports: "Last 20 reports sent",
  noReports: "No automatic reports have been sent.",
  forget: "Delete submitted data and reset ID",
  forgetHelp:
    "Once the collector confirms deletion, reports, written feedback, and local send history are cleared.",
  feedback: "Send feedback",
  feedbackHelp:
    "Keep personal information, passwords, and other secrets out. You can preview exactly what will be sent.",
  category: "Category",
  problem: "Problem",
  suggestion: "Suggestion",
  message: "Message",
  includeCodes: "Include recent error codes",
  preview: "Preview what will be sent",
  edit: "Edit",
  send: "Send",
  sent: "Feedback sent.",
};

export function diagnosticsMessages(language: string) {
  return /^tr\b/i.test(language) ? tr : en;
}
