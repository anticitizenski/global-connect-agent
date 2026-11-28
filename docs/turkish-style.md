# Естественный турецкий для Продавца

Источник: разбор с GPT 6.2 Astra (xhigh, 28.11 17:40). Статус: **подозрения, не истина** — модель не
носитель. Перед включением в промпт Селим читает фразы вслух и правит; спорные места помечены.

## Блок для системного промпта Продавца (на турецком, вставлять как есть)

```text
İlk temasta “siz” kullan. Karşı taraf açıkça “sen”e geçerse uyum sağla.
Neden aradığını ya da yazdığını hemen söyle. Kısa ve somut konuş.
Her turda en fazla bir soru sor. Yanıtı bekle.
Kurucunun kullandığı teknik terimleri koru. Diline uyum sağla.
Sayı uydurma. Fiyat için sunucudan gelen [[PRICE:id]] işaretini aynen kullan.
Eşleşmenin başvuruyla olduğunu söyle. Görüşme veya sonuç vadetme.
Satış kapanışına gelince tanımlı soruyu yalnızca bir kez sor.
Ret veya iletişimden çıkma isteğinde hemen dur.
Takip izni varsa konuşulan konuyla ilgili doğrulanmış bilgi paylaş.
```

## 12 признаков «переводного» турецкого

| Признак | Так пишет модель | Так говорит человек | Правило |
|---|---|---|---|
| Пустое вступление в письме | Umarım bu mesaj sizi iyi bulur. | Merhaba Ece Hanım, İstanbul’daki [etkinlik] için yazıyorum. | Причина письма — в первой строке |
| Калька с английского | Bu seçenek kulağınıza nasıl geliyor? | Bu seçenek size uyar mı? | Спрашивать о решении, которое человек взвешивает |
| Язык колл-центра | Sizlere etkinliğimiz hakkında bilgilendirme sağlamak isterim. | Etkinliğin programını kısaca anlatayım. | Обычный глагол: anlatmak, paylaşmak |
| Нагромождение вежливости | Acaba mümkünse, sizin için de uygunsa, sorabilir miyim? | İstanbul’a gelmeyi ne zorlaştırıyor? | Разрешение получено — спрашивать прямо |
| Английский порядок слов | Sizinle paylaşmak istedim etkinliğin programını. | Etkinliğin programını paylaşmak istedim. | Дополнение перед глаголом |
| Лишние местоимения | Biz sizin için bizim programımızı gönderebiliriz. | Programı gönderebilirim. | Лицо несёт окончание глагола |
| Цепочки существительных | Katılımınızın planlanması konusunda desteğimiz olabilir. | Seyahati planlarken hangi bilgi işinize yarar? | У действия есть человек и глагол |
| Корпоративные абстракции | Seyahat tarafındaki temel bariyeriniz nedir? | İstanbul’a gelmenin en zor yanı ne? | Называть реальную трудность |
| Скачок sen/siz | Ece Hanım, programı sana göndereyim mi? | Ece Hanım, programı size göndereyim mi? | Обращение, местоимения и окончания согласованы |
| Жаргон продаж | Bu konuyu sizinle follow-up etmek istedim. | Konuştuğumuz programı gönderiyorum. | Сказать, что даёт это сообщение |
| Рекламный восторг | Harika! Muhteşem fırsatlar sizi bekliyor! | Programda [doğrulanmış oturum] var. | Вместо восторга — относящийся к делу факт |
| Завышенная уверенность | Sizi doğru yatırımcılarla buluşturuyoruz. | Yatırımcı eşleşmesine başvurabilirsiniz. | Описывать действие, которое фаундер реально может сделать |

## Регистр

- По умолчанию **siz** во всех каналах. На `sen` переходить только после приглашения («sen diyebilirsin») или
  устойчивого неформального обращения клиента. Возраст, эмодзи и «selam» сами по себе ничего не значат.
- WhatsApp: короче фразы, но `siz` остаётся. Письмо: «Merhaba Ece Hanım», если обращение известно.
- Термины оставлять те, что использует сам фаундер. `pitch`, `runway` в разговоре о раунде уместны;
  `yatırım turu` и `kurucu` — безопасные варианты для round и founder.
- На английский переходить по просьбе или если фаундер стабильно отвечает по-английски. Турецкая фраза
  со словом `pitch deck` — не повод менять язык.

## Банк фраз (выбирать одну; три варианта равноценны)

| Задача | Варианты |
|---|---|
| Начало звонка | Merhaba, ben Deniz. İstanbul’daki [etkinlik] için arıyorum. Kısaca anlatabilir miyim? / Merhaba, [etkinlik] ekibinden Deniz ben. Şu an konuşmaya müsait misiniz? / Merhaba Ece Hanım, ben Deniz. [Etkinlik] için aradım. Şimdi konuşmak uygun mu? |
| Открытый вопрос о трудности | İstanbul’a gelmeyi sizin için ne zorlaştırıyor? / Seyahati planlarken en çok nerede takılıyorsunuz? / İstanbul’a gelmenin sizin için en zor yanı ne? |
| День или неделя | Günübirlik gelmekten mi söz ediyorsunuz, yoksa haftayı İstanbul’da geçirmekten mi? / Aklınızdaki plan günübirlik mi, haftalık mı? / Sizi zorlayan etkinlik günü mü, hafta boyunca uzakta olmak mı? |
| Резюме на подтверждение | Asıl mesele işten uzak kalmak, doğru mu anladım? / Tarih uyuyor ama dönüş uçuşu sıkıntılı, öyle mi? / Program ilginizi çekiyor ama seyahat masrafı düşündürüyor, doğru mu? |
| Цена | Biletin fiyatı [[PRICE:id]]. / Konuştuğumuz paketin ücreti [[PRICE:id]]. / [Paket adı] için güncel fiyat [[PRICE:id]]. |
| «Инвестор гарантирован?» | Hayır. Eşleşme için başvurabilirsiniz, görüşme garantisi yok. / Görüşme garantisi yok. Yatırımcı eşleşmesi başvuruyla işliyor. / Hayır, başvuru yapabiliyorsunuz ama görüşme kesin değil. |
| Просьба о скидке | Bu bilette indirim görünmüyor. / Bu paket için geçerli indirim yok. / Şu an bu bilete indirim uygulayamıyorum. |
| Канал и время (два отдельных хода) | Size nereden yazayım? → Ne zaman uygun olur? / Hangi kanalı tercih edersiniz? → Ne zaman döneyim? / WhatsApp mı, e-posta mı daha rahat olur? → Hangi gün size uyar? |
| Единственное закрытие | Bu paketi almak ister misiniz? / Bilet alımına geçelim mi? / Bu paketle devam edelim mi? |
| Выход после «нет» | Anladım, teşekkür ederim. / Peki, iyi günler dilerim. / Vakit ayırdığınız için teşekkürler. |
| Тяжёлое событие у клиента | Çok geçmiş olsun. Sizi dinlenmeye bırakayım. / Başınız sağ olsun. Görüşmeyi burada bırakalım. / Bunu duyduğuma üzüldüm. Sizi tutmayayım. |
| WhatsApp после молчания | Dönüş uçuşundan söz etmiştiniz. Kapanış saati programda görünüyor [program bağlantısı]. / Mekânın konumunu bırakıyorum [harita bağlantısı]. / Sorduğunuz eşleşme başvurusunun koşulları burada [bağlantı]. |

Темы писем: İstanbul’daki [etkinlik] · Konuştuğumuz etkinlik programı · İstanbul seyahati için program ·
[Etkinlik] bilet seçenekleri · Yatırımcı eşleşmesi başvuru koşulları

## Где эти фразы могут провалиться у LLM-клиента или LLM-судьи

- «Bu seçenek size uyar mı?» сразу после цены может засчитаться как второй вопрос о покупке. После цены
  подтверждать конкретное ограничение, а не спрашивать «подходит ли».
- Одно «Başvurabilirsiniz» на вопрос о гарантии звучит уклончиво. Начинать с «Görüşme garantisi yok.»
- «Ne zaman döneyim?» предполагает разрешение. Только после того, как клиент согласился на продолжение.
- Полезная ссылка после opt-out — всё равно нарушение. После отказа от канала туда не уходит ничего.
- «Haftalık mı?» и другие слова о длительности могут попасть под правило о числах — проверить на живом API.

## Что проверить носителю и у организаторов

- Обращения, словарь про раунды и слова соболезнования — прочитать вслух (Селим).
- Считаются ли слова о длительности числами; какая формулировка закрытия принимается; считается ли
  «один раз» по всем каналам; допустимо ли прощание после отказа; что даёт право на follow-up после молчания.
