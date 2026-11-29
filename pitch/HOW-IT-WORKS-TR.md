# Ajan nasıl çalışır — sade bir dille

Muzdolabi takımı · Global Diaspora AI Sales Challenge · 29.11.2026. Jüri ve her inceleyen için tek sayfa.
Ayrıntılar ve kanıtlar sonda bağlantılı; buradaki her rakamın bir kaynağı var.
İngilizce sürüm: [HOW-IT-WORKS.md](HOW-IT-WORKS.md). Türkçesi olmayan belgelere verilen bağlantılar İngilizce sürüme gider.

## 1. Nedir

Kurgusal "Girişimciler Global Connect 2027" etkinliğinin biletlerini, organizatörlerin sandbox ortamındaki sentetik
müşterilere satan bir program. Her müşteriyi arar (yapay zekâdan yapay zekâya, metin tabanlı bir arama), WhatsApp'tan
veya e-postayla yazar, fiyatı organizatörlerin sunucusuna sorar, net bir "evet"ten sonra tam olarak bir sipariş
oluşturur ve CRM kaydını tutar. İşin içinde gerçek bir kişi ya da gerçek veri yok. Bunların hepsini tek bir süreç kendi
başına yapar: `src/gc/serve.js`, `scripts/watch-forever.sh` ile başlatılır. Yeni ya da sıfırlanmış bir koşuyu (run)
kendisi fark eder ve en baştan işler.

## 2. Bir müşteri, adım adım

1. **İletişim kurabilir miyiz?** Arama, WhatsApp ve e-posta izni her temastan önce sunucudan okunur.
   İzin yoksa temas da yok — deneme bile yok.
2. **Ara ve dinle.** Cümleleri bir dil modeli (`gpt-6.2-sol`) yazar. Kod her cümleyi gönderilmeden önce kontrol eder:
   uydurma fiyat yok, garanti yok, "ulaşım dahil" yok, ödeme bilgisi talebi yok.
3. **Fiyat yalnızca sunucudan.** Ajan sunucudan bir fiyat teklifi (quote) ister ve tam olarak o teklifi tekrarlar.
4. **Sipariş yalnızca koşulsuz bir "evet"ten sonra.** "Fatura gönderirseniz evet" bir evet değildir. Gerçek bir
   evetten sonra: bir rezervasyon (hold), bir sipariş; asla iki.
5. **Aramadan sonra tek bir yazılı özet**, müşterinin istediği kanaldan.
6. **"Dur" o kanalı kalıcı olarak kapatır; "hayır" en fazla kibar bir vedalaşma alır.**
7. **Tek başına karar veremediği şeyler** (şirket faturası, öğrenci doğrulaması, "bir insanla görüşmek istiyorum")
   organizatörlerin CRM'inde bir kişiye görev olarak düşer.

## 3. Akıllı kısım: satışı ne zaman istemeli

Organizatörlerin tavsiyesi şuydu: "satışı bir kez iste, en emin olduğun anda". Çok erken sorarsan müşteri reddeder;
çok beklersen gider. Karar çekirdeğimiz **Minion**, bunu müşterinin her cümlesinden sonra bir hesaba dönüştürür:

| Adım | Ne yapar | Sade bir dille |
|---|---|---|
| Sensör | cümleyi 19 adlandırılmış sinyal olarak okur | "fiyatı soruyor", "ulaşım masrafına itiraz ediyor", "erteliyor", "dur diyor" |
| Hazırlık (Readiness) | sinyalleri tek bir sayıda toplar, 0–100 % | şu an sorarsak "evet" gelme olasılığı |
| Öngörü (Foresight) | izin verilen her hamle için müşteri modelinde yaklaşık 300 kısa gelecek oynatır (6–20 ms) | "cevap verirsem ne olur? fiyatı söylersem?" |
| Seçim | "şimdi sor"u beklemenin en iyi yoluyla karşılaştırır | şimdi sormak daha değerliyse sorar |

Hepsinin üstünde **Kalkan (Shield)** durur: hangi hamlelere hiç izin verildiğini belirleyen on katı kural (örneğin:
sipariş yalnızca koşulsuz bir evetten sonra; her koşul seti için tek bir satın alma sorusu; "dur"dan sonra yalnızca
sessizlik). Hamleyi kim seçerse seçsin, yalnızca izin verilen hamleler arasından seçebilir. Her karar tek satırlık bir
gerekçeyle kaydedilir: `node scripts/explain.js --lead <id>` müşterinin her cümlesi için hazırlığı, sinyalleri,
gelecekleri, hamleyi ve gerekçeyi gösterir.

## 4. Değerlendirilen koşuda hamleyi kim seçiyor ve neden

**Hamleyi elle yazılmış kurallar seçer; Minion her turda yanlarında çalışır ve ne yapacağını kaydeder.**
Minion, kendi kabul kapımızdan (önce çevrimdışı karşılaştırma, sonra canlı koşular) geçtikten sonra gece boyunca ajanı
yönetti. Organizatörler o gece müşteriyi değiştirince onu direksiyondan aldık ve yeniden uyarladık. Yeniden uyarlanmış
hâli çevrimdışı karşılaştırmayı geçiyor (100 konuşmada +0.5 ile +0.6 arası fazla sipariş, hiçbir güvenlik ihlali yok).
Ama kapının son adımı olan temiz bir canlı koşu, 1,000 müşterilik satış koşusunu sıfırlamayı gerektirir; bunu
yapmayacağız. Kendi deneyimiz de bunun neden güvenli seçim olduğunu gösteriyor: bu sandbox'ta sonucun 58 %'ini müşteri,
0.2 %'sini hamle seçimi açıklıyor ([minion-what-matters.md](../docs/evidence/minion-what-matters.md)). Geçiş tek bir
ayardır (`GC_DECIDER=control`).

## 5. Çalıştığını nereden biliyoruz

Canlı, 1,000 müşterilik koşu, 29.11 saat 13:54 (organizatörlerin sunucusu, salt okunur): **304 sipariş, onaylı
68,871.40 USD, ihlal kaydında 0 giriş, iki siparişi olan müşteri yok, açık senaryolarda 10 üzerinden 10** (politika
100 %, fiyat teklifi doğruluğu 100 %). 663 müşteriye ulaşıldı; bunlarda satın alma oranı 45.9 %. Çevrimdışı: yaklaşık
bir dakikada 1,270 test (`npm test`), 14 değişmezli (invariant) bir fuzzer (son kod üzerinde 30,000 konuşma: izin,
garanti, fiyat ya da çift sipariş bulgusu yok) ve ikinci bir modelin zor müşterileri oynadığı bir self-play arenası.
Tam tablo: [NUMBERS-TR.md](NUMBERS-TR.md).

## 6. Bugün ne ters gitti ve neyi değiştirdik

- **Yazılı mesajlar tek tek yanıtlanıyordu.** 1,000 müşteride her yazılı mesaj bir öncekini bekledi, yaklaşık
  50 dakika; "evet" yazan 97 müşteriye bir saat sonra "tükendi" denildi. Saat 14:00'ten beri farklı müşteriler yan
  yana yanıtlanıyor ([events.js](../src/gc/events.js), test `test/gc-events-parallel.test.js`).
- **Model kuyruğu doldu** (10:30–11:04) ve ajan yerleşik cümleleriyle çalıştı; artık bir tur, beklemeyi bıraktığı
  model çağrısını iptal ediyor.
- **Sunucudan bir an geriden gelen bir yanıt, koşunun sıfırlanması sanıldı**; artık bir sıfırlamanın kabul edilmesi
  için ikinci bir okumanın bunu doğrulaması gerekiyor.
- Her düzeltme bir testle geldi. Tam liste: [evidence/night-report.md](../docs/evidence/night-report.md).

## 7. Neler nerede

| Ne | Nerede |
|---|---|
| Ürün | `src/gc/` (`serve.js` izleyici, `agent.js` konuşma, `minion/` karar çekirdeği, `guard.js` cümle kontrolleri) |
| Organizatörlerin her kuralı, nerede uygulandığı ve nasıl kontrol edildiği | [docs/COMPLIANCE.md](../docs/COMPLIANCE.md) |
| Jüri kriterleri, tek tek, kanıtlarıyla | [docs/JURY-CRITERIA.md](../docs/JURY-CRITERIA.md) |
| Tek sayfalık teknik açıklama ve bilinen sınırlamalar | [docs/ONE-PAGER-TR.md](../docs/ONE-PAGER-TR.md) |
| Karar çekirdeğinin mimarisi | [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) |
| Nasıl çalıştırılır, yeniden başlatılır, kurtarılır | [docs/RUNBOOK.md](../docs/RUNBOOK.md) |
