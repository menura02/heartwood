[English](2026-12-04-code-audit.md) | [Türkçe](2026-12-04-code-audit.tr.md)

# Kod denetimi ve düzeltmeler, 2026-12-04

Bu rapor `terminal/` içindeki terminal istemcisinin tam denetimini, düzeltmeler için seçilen sırayı, her düzeltmenin neyi değiştirdiğini ve nedenini anlatır.

## Kapsam ve varsayılan yük

Heartwood, aynı Matrix sunucusundaki iki kişi arasında uçtan uca şifreli metin sohbeti için bir terminal istemcisidir. Denetim, süreç başına bir kişi, birkaç oda ve sunucuyu yaklaşık 1,5 saniyede bir yoklayan canlı sohbet varsaydı. Sunucu ve üzerindeki diğer hesaplar, kodun zaten yaptığı gibi güvenilmez kabul edildi.

Denetim `terminal/src` dizininin tamamını, birim testlerini, entegrasyon işçisini, CI ve sürüm iş akışlarını ve yerel kitaplık kurulum betiğini okudu. `integration/`, `lab/` ve `ci/` içindeki Python yardımcılarına göz attı. Yerelleştirme kataloglarını satır satır, Matrix SDK’sını ve Synapse’i incelemedi.

## Bulgular

| # | Grup | Bulgu | Konum |
| --- | --- | --- | --- |
| 1 | Mutlaka düzeltilmeli | Davet seli bir hesabı kalıcı olarak kilitleyebilir | `src/client.ts` eşzamanlama döngüsü, `src/profile.ts` 1 MiB sınırı |
| 2 | Düzeltilmeli | Çözülen iletilerin gönderen güven denetiminin birim testi yok | `src/client.ts` `decode()` |
| 3 | Düzeltilmeli | `/conversations` ağ ve oturum hatalarını kullanılamayan oda olarak gösterir | `src/client.ts` `conversations()` |
| 4 | İyi olur | `history()` ve `status()` yalnızca entegrasyon işçisi için var | `src/client.ts` |
| 5 | İyi olur | Görüntüleme tekilleştirme kuralı iki kez yazılmış | `src/chat-feed.ts`, `src/chat-session.ts` |
| 6 | İyi olur | Eksik yol için `lstat` yardımcısı ve bir kayıt tür denetimi kopyalanmış | `src/profile.ts`, `src/profile-lock.ts` |
| 7 | İyi olur | Yalnızca çağrı aktaran bir yöntem ve tekrarlanan bir denetim | `src/live-timeline.ts`, `src/history.ts` |

## Sıra ve nedenleri

1. **Önce bulgu 1.** Somut bir arızası olan ve uygulama içinden kurtarılamayan tek güvenlik sorunu budur. Sunucudaki herhangi bir başka hesap tetikleyebilir.
2. **Sonra bulgu 2.** `client.ts` içinde başka kod değişmeden önce okuma tarafındaki en önemli güvenlik kuralını korumaya alır. Sonraki değişiklikler bu güvenlik ağıyla yapılır.
3. **Bulgu 3.** Aynı dosyada küçük bir davranış düzeltmesidir ve kodun başka bir yerde zaten uyguladığı kuralı yeniden kullanır.
4. **En son bulgu 4–7.** Davranışı değiştirmezler. 1–3’ün testleri hazır olduktan sonra yapılırlar, böylece bir temizlik hatası yakalanır.

## Neler düzeltildi ve neden

### 1. Davet seli kilidi

- **Sorun:** Her eşzamanlama, geçerli bekleyen tüm davetleri sınırsız olarak `profile.json` dosyasına kaydediyordu. Profil 1 MiB üzerinde kaydedilmez. Başka bir hesaptan yaklaşık 15.000 davet her kaydı başarısız kılardı. Eşzamanlama imleci hiç ilerlemez, her yeniden başlatma aynı davetleri yeniden oynatırdı. `/reject` ve `/block` çalışan bir eşzamanlama veya kayıt gerektirdiği için kullanılamazdı.
- **Düzeltme:** İstemci en fazla 64 davet saklıyordu (`maxStoredInvites`). Bu sınır gerçek bir daveti kaybettirebildiği için ikinci denetimde değiştirildi. Bkz. [İkinci denetim](#i̇kinci-denetim).

### 2. Gönderen güven denetimi

- **Sorun:** `decode()` bir iletiyi yalnızca gönderen kullanıcı, cihaz, iki açık anahtar ve boş bir iletme zinciri sabitlenmiş cihazla eşleşirse gösterir. Bu karşılaştırmalardan biri kaldırıldığında başarısız olan bir test yoktu.
- **Düzeltme:** Karşılaştırma değişmeden `src/policy.ts` içindeki saf `trustedSender()` işlevine taşındı. `decode()` bu işlevi çağırır.
- **Test:** `test/policy.test.ts` içindeki tablo testi yanlış kullanıcı, eksik kullanıcı, yanlış cihaz, yanlış Curve25519 anahtarı, yanlış veya eksik Ed25519 anahtarı, iletilmiş anahtarlar ve eksik sabitleme durumlarını kapsar. İletme denetimi kaldırılınca test başarısız olur.

### 3. `/conversations` içinde gizlenen hatalar

- **Sorun:** Bir oda denetlenirken oluşan her hata kullanılamayan oda olarak sayılıyordu. Kopan bağlantı veya süresi dolmuş oturum bu yüzden bozuk odalar listesi gibi görünüyordu.
- **Düzeltme:** `conversations()` artık ortak `roomHidden()` yardımcısıyla `onboardingStep()` ile aynı kuralı kullanır. İlke hataları ve durumunu gizleyen odalar (HTTP 403 veya 404) sayılır. Bağlantı hataları, geçersiz oturumlar ve diğer hatalar bildirilir. Test, `MatrixTransportFailure` sınıfının `HeartwoodError` alt sınıfı olduğunu gösterdi. Bu yüzden açıkça dışarıda bırakılır.
- **Test:** Yeni birim testi ilke hatasının ve 403’ün sayıldığını, bağlantı hatasının ve 401’in bildirildiğini denetler.

### 4. Yalnızca test için olan istemci yöntemleri

- **Düzeltme:** `Heartwood.history()` ve `Heartwood.status()` kaldırıldı. Entegrasyon işçisi artık `historyPage()` ve odanın `conversations()` kaydını kullanır.
- **Neden:** Uygulama bunları hiç çağırmıyordu. Okunması ve tutarlı tutulması gereken genel API’ydiler.

### 5. Yinelenen tekilleştirme kuralı

- **Düzeltme:** `ChatFeed` boyut sınırını kurucu bağımsız değişkeni olarak alır ve `clear()` yöntemi eklendi. `ChatSession`, `new ChatFeed(2048)` kullanır ve yalnızca arama kodunu tutar.
- **Neden:** Aynı görüntüleme kuralı farklı sınırlarla iki yerdeydi. Birindeki düzeltme diğerini atlayabilirdi.

### 6. Kopyalanmış yardımcılar

- **Düzeltme:** `statIfPresent()` artık `src/profile-lock.ts` içinden dışa aktarılır ve kilit dosyaları, profil kökü ve profil dosyaları için kullanılır. `src/profile.ts`, kendi kopyası yerine `src/matrix-response.ts` içindeki `isRecord()` işlevini kullanır.
- **Neden:** Bir kural için tek yardımcı.

### 7. Küçük kalıntılar

- **Düzeltme:** `LiveTimeline.initial()` kaldırıldı ve çağıranlar `show()` kullanır. `isHistoryCursor()`, `isToken()` tarafından zaten yapılan biçim denetimini artık tekrarlamaz.

## Doğrulama

- Tür denetimi ve birim testleri: 121 başarılı, 0 başarısız (`node ci/verify.ts`).
- Belge çiftleri ve bağlantılar: başarılı (`node ci/check-docs.ts`).
- Sürüm paketleme testleri: başarılı (`python -B ci/test_release.py`).
- WSL laboratuvarı üzerinden Synapse entegrasyonu: başarılı (`node integration/run-local.ts`).
- Gerçek Windows ConPTY testi: başarılı (`node integration/run-pty.ts`).
- Linux PTY testleri ve otomatik demo yerelde çalıştırılmadı. CI bunları çalıştırır.

## İlk denetimden sonra kalan sınırlar

Bu bölüm ikinci denetimde düzeltildi. İlk sürüm, yok sayılan davetlerin eskiler reddedilince görüneceğini söylüyordu. Bu yanlıştı: sunucu her daveti bir kez gönderir, bu yüzden yok sayılan davet kayboluyordu.

- Girişten sonraki ilk eşzamanlamanın filtresi yoktur ve 16 MiB ile sınırlıdır. Bkz. ikinci denetimin 2. bulgusu.
- Sonunda boşlukla yapıştırılan bir `/verify` kodu reddedilir. Bir test bunu gerektirir, yani bu bir kusur değil, bilinçli bir karardır.

## İkinci denetim

Yukarıdaki düzeltmeler dahil çalışma ağacının ikinci denetimi dört madde buldu.

| # | Grup | Bulgu | Sonuç |
| --- | --- | --- | --- |
| 1 | Mutlaka düzeltilmeli | 64 davet sınırı, seli izleyen gerçek bir daveti kaybettirir | Düzeltildi |
| 2 | Düzeltilmeli | İlk eşzamanlama 16 MiB’ı aşınca yeni giriş genel bir hatayla başarısız olur | Düzeltildi |
| 3 | Düzeltilmeli | `lab/registration-token.ts` pakete giriyor ama hiçbir kullanıcı akışı çalıştırmıyor | Düzeltildi |
| 4 | İyi olur | Boş `HEARTWOOD_LANG` istemciyi durdurur | Değiştirilmedi: bir test bu davranışı gerektirir |

### Sıra ve nedenleri

1. **Önce bulgu 1.** İlk denetimden gelen bir gerilemedir ve gerçek eşin davetini kalıcı olarak gizleyebilir.
2. **Sonra bulgu 2.** Aynı eşzamanlama yolundadır ve takılan kullanıcıya bir çıkış yolu gösterir.
3. **Bulgu 3.** Kod siler ve davranışı değiştirmez.
4. **En son bulgu 4.** En küçük maddeydi.

### 1. Selden sonra kaybolan davetler

- **Sorun:** Sunucu bir daveti yalnızca bir kez gönderir. 64 istenmeyen davet saklıyken gerçek eşin sonraki daveti atlanıyor, bir daha gönderilmiyor ve kabul edilemiyordu.
- **Düzeltme:** İstemci gönderen başına en fazla 4 (`maxInvitesPerSender`), toplamda en fazla 1.024 (`maxStoredInvites`) davet saklar. Tek bir sel hesabı artık diğer gönderenleri dışarıda bırakamaz. 1.024 kayıt, 1 MiB profil sınırının çok altında kalır.
- **Test:** Birim testi artık bir hesaptan 100 davetlik sel, sonraki eşzamanlamada gerçek davet, ardından 400 hesaptan 1.200 davet gönderir. Gönderen sınırını, gerçek davetin saklandığını, toplam sınırı ve saklanan boyutu denetler. Gönderen sınırı kaldırılınca test başarısız olur.
- **Kalan sınır:** En az 256 farklı sel hesabı toplam sınırı yine doldurabilir.

### 2. Boyutu aşan ilk eşzamanlama

- **Sorun:** Yeni profilin ilk eşzamanlaması bekleyen tüm davetleri bir kerede döndürür. Yaklaşık 8.000 davetle 16 MiB’ı aşar ve kullanıcı yalnızca genel bir boyut hatası görüyordu.
- **Düzeltme:** İlk eşzamanlama sınırı aşınca istemci yeni `firstSyncTooLarge` hatasını bildirir. Hata olası nedeni ve çıkış yolunu söyler: davetleri başka bir Matrix istemcisiyle reddetmek. Metin İngilizce ve Türkçedir. Sonraki eşzamanlamalar genel hatayı korur.
- **Test:** Bir birim testi iki durumu da denetler.
- **Kalan sınır:** Boyutun kendisi değişmedi. Küçültmek bir eşzamanlama filtresi gerektirir.

### 3. Kullanılmayan laboratuvar betiği

- **Sorun:** `lab/registration-token.ts`, hiçbir belgelenmiş adımın sağlamadığı bir yönetici belirteci gerektiriyordu. Laboratuvar kendi belirtecini içeride oluşturur. Betik yine de her sürüm arşivine giriyordu.
- **Düzeltme:** Betik, iki dildeki iki hata iletisi ve sürüm paketi kaydı kaldırıldı. Tek testi, geçersiz dilin verilen değeri yansıtmadan bildirildiğini denetliyordu. Bu denetim artık `lab/run.ts` üzerinde çalışır.
- **Düzeltme notu:** İkinci denetim bu betiği hiçbir testin çalıştırmadığını söylüyordu. `test/lab.test.ts` çalıştırıyordu.

### 4. Boş `HEARTWOOD_LANG`

- **Sonuç:** Değiştirilmedi. `test/locale.test.ts` boş değerin hata vermesini gerektirir ve README değişkenin `en` veya `tr` kabul ettiğini söyler. Bu bir kusur değil, bilinçli bir karardır.

### Doğrulama

- Tür denetimi ve birim testleri: 122 başarılı, 0 başarısız.
- Belge çiftleri ve bağlantılar ile sürüm paketleme testleri: başarılı.
- WSL laboratuvarı üzerinden Synapse entegrasyonu ve gerçek Windows ConPTY testi: başarılı.
- Linux PTY testleri ve otomatik demo yerelde çalıştırılmadı. CI bunları çalıştırır.
