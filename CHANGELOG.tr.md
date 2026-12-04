[English](CHANGELOG.md) | [Türkçe](CHANGELOG.tr.md)

# Değişiklik kaydı

## Yayımlanmamış

- Profilde gönderen başına en fazla 4, toplamda en fazla 1.024 bekleyen davet saklanır. Davet seli artık her eşzamanlamayı durduramaz veya başka bir gönderenden gelen sonraki daveti gizleyemez.
- Yeni bir profilin boyut sınırını aşan ilk eşzamanlaması açıklanır. Bunun nedeni genellikle çok sayıda bekleyen davettir.
- Kullanılmayan laboratuvar kayıt belirteci betiği kaldırıldı.
- `/conversations` ağ ve oturum hatalarını, etkilenen odaları kullanılamaz saymak yerine bildirir.
- Düzeltmeleri ve sıralarını içeren bir kod denetimi raporu eklendi.
- Yerel depo parolası ve yeni profilde onayı, kayıt veya girişten önce sorulur. Kısa veya eşleşmeyen parola en fazla üç kez yeniden sorulur ve artık yerel profili olmayan kayıtlı bir hesap bırakmaz.
- Boşta bekleyen canlı sohbette oda durumu ve geçmiş istekleri atlanır. Oda etkinliği yoksa yenileme yalnızca eşzamanlama isteği gönderir.
- Yerel engelleme kaydedildiği halde sunucu güncellemesi veya ortak odalardan çıkış başarısız olursa engellemenin nasıl tamamlanacağı açıklanır.
- Kayıt sırasında alınmış veya geçersiz kullanıcı adı, eksik belirteç akışı yerine Matrix hatası olarak bildirilir. Kullanıcı adı alınmışsa `login` önerilir.
- Mimari belgesine kod haritası eklendi.
- Synapse laboratuvarı CI’da, README’de ve sürüm paketinde hash ile kilitlenmiş gereksinim dosyasından kurulur.
- İndirilen yerel Matrix kripto kitaplığı kurulumda ve `doctor` içinde sabitlenmiş SHA-256 özetleriyle doğrulanır, eşleşmeyen kitaplık kaldırılır.
- Paketlenmiş istemcinin ihtiyaç duyduğu oda etkinliği izleyicisi sürüm paketine eklendi. Paketin tüm istemci kaynaklarını ve testlerini içerdiği denetlenir.
- CI, her PR commit’inde iki kez yerine `main` gönderimlerinde ve PR’larda çalışır. Laboratuvar bağımlılıkları önbelleğe alınır ve GitHub Actions ile npm için Dependabot eklendi.

## 0.6.2

- Açık sohbet geçmişini ilk karşı tarafa bağla, profil anahtar deposu yollarını doğrula ve kesintiye uğrayan profil kaldırmayı güvenle toparla.
- Saklanan geçmiş imleçlerini sınırla ve Synapse testlerinin ağa erişmesi için geçici laboratuvar bağlamı iste.
- Açılmış sürüm arşivinde paketlenmiş istemci içe aktarımını doğrula.

## 0.6.1

- Matrix yanıtları işlenmeden önce doğrulanır ve yanıt gövdesinin okunması boyutla sınırlanır.
- Ortak eşzamanlama imleci sohbet iptalinden bağımsızdır. Profil kapanmadan önce devam eden işler tamamlanır.
- Desteklenen sürümsüz profil metaverileri mevcut kilit altında geçirilir ve SDK anahtar deposu korunur.
- Sürüm taslağı oluşturulmadan önce ZIP açılarak Windows ve Linux’ta kontrol edilir.

## 0.6.0

- Bağlamsal Tab tamamlama ve yardım, canlı sohbet içinde geçmiş, sınırlı yerel arama ve oturum içi okunmamış göstergesi eklendi.
- Çevrimdışı yerel profil inceleme ve onaylı kaldırma ile gönderim politikası denetimlerini paylaşan ayrıntılı durum raporu eklendi.
- Eğik çizgiyle başlayan metni göndermek için sohbette `/send MESAJ` kullan.

## 0.5.0

### Eklenenler

- Çalışma ortamını, yerel kripto bağlayıcısını, profil dizini erişimini ve isteğe bağlı Matrix bağlantısını `doctor` ile denetle.
- Yönlendirmeli kayıt veya giriş için `onboard`, sohbete hazırlıkta sonraki adım için `/guide` kullan.
- Şifreli sohbet ve yeniden bağlanma için Linux veya WSL’de iki hesaplı geçici demoyu çalıştır.
- Windows ConPTY kapsamı eklendi. Geçici hatalar, süresi dolmuş belirteçler ve değişen cihaz anahtarları için testler genişletildi.

## 0.4.0

### Eklenenler

- Terminal istemcisi ve yerel Synapse laboratuvarı İngilizce ve Türkçe arayüz sunar. Varsayılan dil İngilizcedir. `--lang en|tr` seçeneği `HEARTWOOD_LANG` ortam değişkeninden önceliklidir.
- İngilizce `register` ve `login` komutları ile İngilizce etkileşimli komutlar eklendi.
- Güncel belgeler ve kaynak paketi kurulum kılavuzu her iki dilde sunulur. GitHub taslak sürümleri İngilizce ve Türkçe sürüm notları içerir.

### Uyumluluk

- Önceki Türkçe başlangıç komutları ve etkileşimli komutlar her iki arayüz dilinde de çalışır. Terminal çıktısını eşleştiren betiklerde dili açıkça seç.

## 0.3.0

### Eklenenler

- Canlı sohbet bağlantı ve geçmiş tamamlama durumlarını gösterir. Geçici bağlantı hatalarında sınırlı süreyle otomatik dener. `/yenile` ile elle devam edilebilir.
- `/bekleyenler` belirsiz gönderimlerin oda kimliklerini gösterir. `/vazgec` açık onayla yerel takibi bırakır. Mesaj sunucuya ulaşmış olabilir. `/tekrar` aynı işlem kimliğini ve şifreli yükü kullanır.
- Windows ve Linux için tip kontrolü ve birim testleri, Linux için ayrı Synapse ve POSIX PTY işleri eklendi.

### Düzeltmeler

- Gizli girişler ekrana yansımaz. Gelen bildirimler yazılan taslağı korur. Terminal tarafından işaretlenen çok satırlı yapıştırma bütünüyle reddedilir.
- Ctrl+C ve normal çıkış, terminali ve profil kilidini bırakır. Çıkış sırasında canlı HTTP çağrısı iptal edilir.

### Uyumluluk

- Mevcut profiller ve düz 64 haneli cihaz kodu girişi desteklenir. `/kimlik` çıktısı artık hesap, cihaz ve sekiz gruba ayrılmış tam kodu içerir. Çıktıyı metin olarak işleyen betikler biçimini güncellemelidir.

### Bilinen sınırlamalar

- Bekleyen gönderimler süreç belleğinde tutulur. Çerçevesiz yapıştırma ardışık tuş girişinden ayırt edilemez.
- Gerçek PTY testi Linux ve WSL'de çalışır. Windows yerel PTY davranışı bu testle doğrulanmadı.
