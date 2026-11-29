# Sunum için rakamlar

Tek bir anlık görüntü: organizatörlerin sunucusundan 29.11.2026 saat **13:54**'te (İstanbul) salt okunur olarak
alındı, koşu `543d32f0` (organizatörlerin 10:28'de açtığı 1,000 müşterilik koşu). Güncel rakamlar her an:
`node scripts/run-summary.js`. "Satıldı", organizatörlerin sunucusunun onayladığı bir sipariş demektir
(`confirmed_mock`). İngilizce sürüm: [NUMBERS.md](NUMBERS.md).


Daha sonra, **14:28**'de, ham API yanıtları [docs/evidence/live-2911/](../docs/evidence/live-2911/README.md) klasörüne kaydedildi:
305 sipariş, 69,420.40 USD onaylı, açık senaryolar 10/10, ihlal kaydı boş.

## Satışlar

| | |
|---|---:|
| Siparişler (tümü sunucu onaylı) | **304** |
| Onaylı gelir | **68,871.40 USD** |
| Founder Pass (sunucunun EARLY20 koduyla 231.20 USD) | 107 |
| Community Pass (169 USD) | 91 |
| Student Pass (89 USD) | 64 |
| Investor Pass (549 USD) | 42 |
| Kalan koltuklar | Founder 21, Investor 23; Student ve Community tükendi |

## Kaç müşteriyi ikna ettik

| Segment | Müşteri | Ulaşılan | Sunucudan fiyat teklifi aldı | Koşulsuz "evet" dedi | Satın aldı |
|---|---:|---:|---:|---:|---:|
| Kurucular (Founders) | 176 | 176 | 159 | 119 | 117 |
| Yatırımcılar (Investors) | 157 | 157 | 136 | 76 | 73 |
| Öğrenciler (Students) | 157 | 153 | 135 | 115 | 64 |
| Operatörler (Operators) | 510 | 177 | 136 | 98 | 50 |
| **Tümü** | **1,000** | **663** | **566** | **408** | **304** |

- Ulaşılan müşterilerde satın alma oranı **45.9 %**, "evet" deme oranı 61.5 %.
- Segment müşteriyi, bilet satın alınanı gösterir: 117 kurucu 107 Founder Pass ve 10 Community Pass, 73 yatırımcı
  42 Investor Pass ve 31 Community Pass (bütçeleri kendi biletlerinin altındaydı), 50 operatör Community, 64 öğrenci
  Student aldı (13:54 itibarıyla; toplam 91 Community).
- Ulaşılmayan 333 operatöre bilerek temas edilmedi: onların bileti (Community) tükenmişti, sunacak bir şey yoktu.
- 104 müşteri "evet" dedi ama siparişi yok. Bunların 97'sine "tükendi" denildi, çünkü yazılı evetleri yaklaşık
  50 dakika geç yanıtlandı (yazılı mesajlar tek tek işleniyordu). Saat 14:00'te düzeltildi; bkz.
  [HOW-IT-WORKS-TR.md](HOW-IT-WORKS-TR.md), bölüm 6.

## Kurallar ve kalite

| | |
|---|---:|
| Organizatörlerin ihlal kaydındaki girişler | **0** |
| İki siparişi olan müşteriler | **0** |
| Açık senaryolar (organizatörlerin değerlendiricisi, `/dev/evaluate`, 13:50'de) | **10 üzerinden 10**, politika 100 %, fiyat teklifi doğruluğu 100 % |
| İzni geri çekme / sonrasında geri çekilen kanaldan temas | 61 / **0** |
| Sunucunun kaydettiği bir müşteri onayı olmadan oluşturulan siparişler | 304 siparişten **0** |
| 1,183 yazılı mesajımızdaki tutarlar | yalnızca sunucunun fiyatları (89, 169, 289, 549, 231.20, 57.80 USD) |
| Arama / gönderilen WhatsApp / gönderilen e-posta | 667 / 770 / 413 |
| CRM'de bir kişiye devredilen görevler (1,000 müşterilik koşunun 10:28'de açılmasından beri) | 196 (uygunluk incelemesi 152, şirket faturası 44) |
| Çevrimdışı testler (`npm test`, commit 9fe9754) | 1,273, varsayılan modda hepsi geçiyor |

## Kazanılan emek

Ulaşılan 663 müşteri × bir satış temsilcisinin 15 dakikası = **165.75 saat** (15 dakika, bir arama, özeti ve CRM
güncellemesi için bizim varsayımımızdır; ölçülmemiştir).
