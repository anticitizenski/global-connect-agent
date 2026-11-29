# Global Connect satış ajanı — tek sayfalık teknik açıklama

Muzdolabi takımı · Global Diaspora AI Sales Challenge · 29.11.2026. Kod: `src/gc/` (Node ≥ 24, bağımlılık yok).
İngilizce sürüm: [ONE-PAGER.md](ONE-PAGER.md).

## Nedir

Organizatörlerin sandbox'ı için otonom bir dış satış (outbound) ajanı. Uzun süre çalışan tek bir süreç
(`src/gc/serve.js`) takımın güncel koşusunu (run) — sıfırlamadan sonra da — fark eder ve her potansiyel müşteriyi
(lead) işler: yapay zekâdan yapay zekâya bir arama, müşterinin istediği kanaldan yazılı bir takip, sunucudan fiyat
teklifi, koşulsuz bir "evet"ten sonra bir rezervasyon (hold) ve tam olarak bir sipariş, ve CRM kaydı. Ardından gelen
WhatsApp ve e-postaları yanıtlamayı sürdürür. Cümleleri bir dil modeli (`gpt-6.2-sol`) yazar; neyin söylenebileceğine
ve yapılabileceğine kod karar verir.

## Nasıl karar verir

| Katman | Görevi |
|---|---|
| **Kalkan (Shield)** (kod) | İzin yalnızca sunucudan; her yazmadan önce taze okunur. Fiyatlar yalnızca `/quotes`'tan. Tek sipariş, yalnızca sunucunun kaydettiği koşulsuz bir evetten sonra. Giden her cümle kontrol edilir: garanti yok, uydurma fiyat yok, "ulaşım dahil" yok, ödeme bilgisi talebi yok. On katı kural (H1–H10) hangi hamlelerin hiç geçerli olduğunu belirler. |
| **Sensör** | Müşterinin her cümlesi 19 adlandırılmış sinyale dönüşür (fiyatı soruyor, itiraz ediyor, erteliyor, dur diyor…): OpenAI Decisions API. Kurallar yedek olarak ve "dur"la ilgili her konuda son sözü söyleyen taraf olarak devrede. |
| **Hazırlık (Readiness)** | Veriye göre uyarlanmış ağırlıklar, müşterinin her cümlesinden sonra sinyalleri ve konuşmanın durumunu tek bir sayıya çevirir: şimdi yapılan bir satış talebinin koşulsuz bir evet alma olasılığı. |
| **Öngörü (Foresight)** | Bir hamleden önce, karar başına yaklaşık 300 kısa gelecek, geçerli hamleler arasında paylaştırılarak, veriden sayılarak kurulmuş bir müşteri modelinde oynatılır (6–20 ms). Ajan, şimdi sormak beklemenin en iyi yolundan daha değerliyse sorar. |
| **Arena** | İkinci bir model zor müşteriler uydurur; hakemliği kod yapar; her başarısızlık ya testli bir kod düzeltmesine ya da ajanın neden haklı olduğunu açıklayan yazılı bir gerekçeye dönüşür. |

Değerlendirilen koşuda hamleyi elle yazılmış kurallar seçer (modelin önerdiği hamleyi düzeltirler); Minion gölgede
(shadow) çalışır ve ne yapacağını kaydeder (bkz. son sınırlama). Her karar gerekçesiyle birlikte yazılır
(`.runs/foresight/<run_id>.jsonl`); `node scripts/explain.js --lead <id>` bunu tur tur yazdırır.

## Kategoriler (Tracks)

- **A · Intelligent Sales Decisioning.** Bilet, segmente ve bütçeye göre kuralla seçilir: fiyat teklifindeki toplamın
  altında bir bütçe belirten müşteri, bütçesine uyan biletin sunucu teklifini alır (180'lik bir bütçeye karşı
  Community 169 USD) ya da sade bir "bu bütçeye uyan bir seçeneğimiz yok" yanıtı alır; ardından hiçbir baskı yapılmaz.
  İndirimler yalnızca sunucunun uyguladığı şekilde.
- **D · Evaluation-Driven Agent Improvement.** Kendi değerlendirme setimiz: depoda, sandbox'ın yerel ikizine karşı
  çalışan 1,270 çevrimdışı test (commit `7e7dc5d`: varsayılan modda 1,270 / 1,270; `GC_DECIDER=shadow` ile 1,269 —
  buradaki tek başarısızlık varsayılan modun kendi testidir), 14 değişmezli (invariant) bir fuzzer (son kod üzerinde
  103,000 konuşma), bir self-play arenası (yaklaşık 770 tur; bulguları düzeltildikçe geçme oranı 77 % → 85 % → 94 %),
  bir kural denetimi (organizatörlerin her kuralı iki inceleyici tarafından koda karşı kontrol edildi; 8 bulgu yeniden
  üretildi ve testlerle düzeltildi) ve canlı dev koşusunda bir ölçüm döngüsü (sıfırlama → 10 açık senaryo → tüm
  lead'ler → `/dev/evaluate`): organizatörlerin API değişikliğinden sonra 3/10 → 8/10 → 9/10 → **sıfır denetim
  kaydıyla üst üste on üç döngüde 10/10**. Önce/sonra tabloları: `docs/evidence/night-report.md`.
- Ayrıca ölçüldü: **B** arama başına, o aramada istenen kanaldan tek bir yazılı özet; **C** tekrarlanan bir onay asla
  ikinci bir sipariş oluşturmaz; koşunun ortasında yeniden başlatma hiçbir teması tekrarlamaz (canlı test).

## Sonuçlar (canlı sandbox, 29.11)

**1,000 müşteri** (organizatörlerin 10:28'de açtığı koşu), 13:54'te (İstanbul) alınan salt okunur anlık görüntü:
304 sipariş, tümü `confirmed_mock`, organizatörlerin sunucusunca onaylanan 68,871.40 USD; sıfır denetim kaydı; iki
siparişi olan müşteri yok; bu koşuda açık senaryolarda 10 üzerinden 10 (son kontrol 13:50:03); aynı anda 14 konuşma;
dört biletten ikisi tükendi (21 Founder ve 23 Investor koltuğu kaldı). 667 arama, 770 WhatsApp mesajı ve 413 e-posta
gönderildi; 663 müşteriye ulaşıldı; 566 müşteriye 808 sunucu fiyat teklifi verildi, her biri tek bilet için; 408
müşteri koşulsuz bir evet kaydetti. Bu evetlerin 104'ünün siparişi yok: 97'si bilet tükendikten sonra, yaklaşık
50 dakika geç yanıtlandı, çünkü yazılı mesajlar tek tek yanıtlanıyordu (`9c6f1bb`'de düzeltildi, `c91d632` olarak
birleştirildi). Segmente göre satış hunisi, kişiye devredilen görevler ve kaynaklar:
[README, Impact bölümü](../README.md#impact) (İngilizce). Bundan önceki 25 müşterilik koşular: 10 üzerinden 10 açık
senaryo, sıfır denetim kaydı, 25 lead'den 17–18 onaylı sipariş. Üç lead'in bütçesi, uygun oldukları en ucuz biletin
altında; bu onlara açıkça söyleniyor. Randomize bir deney (200,000 konuşma) burada satışı neyin belirlediğini
gösteriyor: konuşma düzeyinde "sipariş verdi" sonucunun varyansında persona × senaryo dışı davranışın payı 58.2 %;
karar noktalarında, bağlamı içindeki hamlenin ek payı 0.2 %. Karar çekirdeği çevrimdışı, elle yazılmış kurallara
karşı 100 başına sipariş farkı: 28.11 müşterisi, 20,000 seed, +0.80 (güven aralığı +0.65 … +0.95); 29.11 müşterisine
yeniden uyarlamadan sonra, 10,000 seed, +0.53 ± 0.15; katı kural H10'dan sonra, 20,000 seed, +0.63 ± 0.11 (ham çıktı
git'te değil). Canlıda: ölçülebilir bir fark yok. Bunu sunumda da söylüyoruz.

## Bilinen sınırlamalar

- **Müşteri modeli gerçek müşterinin gerisinde kalıyor.** Organizatörler gece boyunca müşteriyi iki kez değiştirdi
  (e-posta biçimi, bütçe kontrolü). Her değişiklik, biz onu konuşma dökümlerinde görene kadar satış kaybettirdi;
  API'nin yapısını izleyen kontrol davranış değişikliklerini görmez. Çevrimdışı ikiz elle güncelleniyor.
- **Hazırlık bir sıralamadır, kalibre edilmiş bir olasılık değil.** Dışarıda tutulan persona ailelerinde AUC 0.925;
  ölçeğin ortasında fazla özgüvenli.
- **İfade seçimi satışa mal olabilir.** Sandbox müşterisi bir cevabı anahtar kelimelere bakarak kabul ediyor. İlk
  "sorumu atladınız"dan sonra ajan kendi verisinden yanıt verir; ama ilk cevap yine modelindir.
- **Bir kanalda söylenen "dur" yalnızca o kanalı kapatır.** Müşteri sonra başka bir kanaldan yazarsa ajan orada
  yanıt verir. Daha katı bir yorum (hiçbir yerden temas yok) tek bir ayar uzaklığında, ama müşterinin kendi talebini
  karşılıksız bırakır.
- **Hız ve ölçek.** Abonelik yoluyla model yanıtı başına yaklaşık 10 sn (ücretli API ile 2–4 sn). 1,000 müşterilik
  koşuda model kuyruğu doldu (14 konuşma, 6 yuva, iptal yok) ve biz fark edene kadar ajan 80 dakika boyunca kodla
  üretilen cümleleriyle çalıştı; artık bir tur, beklemeyi bıraktığı çağrıyı iptal ediyor ve durum satırı geç gelen
  yanıtları sayıyor. Depo, bağlantısı iki kez kopan harici bir diskte duruyor; izleyici artık bu olduğunda kendini
  durdurup yeniden başlatıyor.
- **Karar çekirdeğinin müşteri modelinin bir raf ömrü var.** 29.11'deki müşteri değişikliğinden sonra değerlendirilen
  koşuda hamleyi elle yazılmış kurallar seçiyor (`GC_DECIDER=shadow`). Yeni müşteriye yeniden uyarlanan çekirdek,
  canlıda 229 kararın 81'inde kurallarla aynı hamleyi seçti. Ayrışmalar iki durumdu ve ikisi de 29.11 saat 13:14'te
  çekirdekte düzeltildi: hafızada sunucu teklifi yokken "bu fiyat bütçemin üstünde" (139: kurallar sunucunun
  koşullarını bildirdi, çekirdek ise cevap verecekti; iki durumda da satış mümkün değildi, fark yükümlülükteydi —
  artık katı kural H10) ve bir vedalaşma (8: çekirdek bir cevap daha vermek istedi). Düzeltmeden sonra: canlıda 11'de
  10, çevrimdışı 100 müşteri başına +0.63 ± 0.11 sipariş, ihlal yok. Kararı çekirdeğin verdiği temiz bir canlı koşu,
  satışları tutan koşunun sıfırlanmasını gerektiriyor; bu yüzden son teslim saatinden önce ölçülmedi.
- **Olduğu hâliyle gerçek insanlar için değil.** Gerçek kişilere ulaşmak; bu sandbox'ın modellemediği izin kayıtları,
  yargı bölgesi kuralları ve telefonla pazarlama kuralları gerektirir.

## Maliyet ve yeniden üretim

Sinyaller: müşteri cümlesi başına 0.03 sent. Model yanıtları: modelin tarifesi; tüm hackathon için 14 USD'nin altında
ücretli API, gerisi bir ChatGPT aboneliği üzerinden. `npm test` her şeyi çevrimdışı çalıştırır;
`node src/gc/serve.js --dry` ajanın güncel koşuda ne yapacağını hiçbir şey yazmadan gösterir;
`scripts/watch-forever.sh` izleyiciyi çalıştırır.
