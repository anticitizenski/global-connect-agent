'use strict';
const {sentences}=require('./guard');
// Only whole conversational closings are silent. Thanks followed by a question or
// new content is an ordinary inbound; a closing is not a permanent opt-out.
function closingOnly(text='') {
  const t=text.normalize('NFKC').toLocaleLowerCase('tr').replace(/[’']/g,"'").trim();
  if(/[?]/u.test(t))return false;
  const parts=t.split(/[.!;,\n]+/u).map(s=>s.trim()).filter(Boolean);
  return parts.length>0&&parts.every(s=>/^(?:teşekkür(?:ler| ederim| ediyorum)|sağ olun|sağol|görüşürüz|görüşmek üzere|hoşça kal(?:ın)?|iyi günler|iyi akşamlar|görüşmeyi (?:zaten )?tamamlamıştık|görüşme(?:miz)? (?:bitti|tamamlandı)|thanks(?: a lot| for (?:your (?:time|help)|the information))?|thank you(?: for (?:your (?:time|help)|the information))?|goodbye|bye(?: bye)?|see you(?: later)?|have a (?:good|nice) (?:day|evening)|we (?:already finished|(?:have |had )?already (?:finished|ended)(?: (?:the |our )?(?:conversation|call))?)|we're done|that(?:'s| is) all|take care)$/.test(s));
}
function writingRequest(text='') {
  if(!/(?:send|write|continue|email|e-mail|whatsapp|yaz|gönder|devam)/iu.test(text))return null;
  if(/e-?mail|e-posta|eposta/iu.test(text))return 'email';
  if(/whatsapp/iu.test(text))return 'whatsapp';
  if(/continue in writing|(?:yazılı|mesajla).*devam|(?:details|bilgi).*(?:message|mesaj)/iu.test(text))return 'written';
  return null;
}
const purchaseQuestion=s=>/\?/u.test(s)&&/\b(?:reserve|buy|purchase|book|proceed|secure)\b|rezerv|satın|ayıra|almak ister|onaylıyor/iu.test(s);
const goalQuestion=s=>/\?/u.test(s)&&/goal|achieve|hedef|amaç|beklenti/iu.test(s);
function withoutPurchaseQuestions(text) {
  return String(text).replace(/\\n/g,'\n').split(/\n\s*\n/).map(p=>sentences(p).filter(s=>!purchaseQuestion(s)).map(s=>s.trim()).join(' ')).join('\n\n');
}
function readySignal(text='') {return /\b(?:ready|let['’]s (?:proceed|book)|how (?:do|can) I (?:buy|book)|I want to (?:buy|book))\b|hazırım|nasıl (?:al|satın)|almak istiyorum/iu.test(text);}
function personalNames(value) {
  if(!value||typeof value!=='object')return [];
  return Object.entries(value).flatMap(([k,v])=>/^(?:(?:full|first|last|customer|persona)[_ ]?)?name$/i.test(k)&&typeof v==='string'?v.split(/\s+/):personalNames(v));
}
function anonymize(value,names=[]) {
  if(typeof value==='string')return names.reduce((s,n)=>n?s.replace(new RegExp(`(?<!\\p{L})${n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?!\\p{L})`,'giu'),'[customer]'):s,value);
  if(Array.isArray(value))return value.map(v=>anonymize(v,names));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!/(?:name|persona|call_summary|contact|notes)/i.test(k)).map(([k,v])=>[k,anonymize(v,names)]));
  return value;
}
module.exports={closingOnly,writingRequest,purchaseQuestion,goalQuestion,withoutPurchaseQuestions,readySignal,personalNames,anonymize};
