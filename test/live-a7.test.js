'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createLiveApiClient}=require('../src/api');
const {createFakeServer,fixture}=require('../src/live/fake-server');
const {openLiveStore}=require('../src/live/store');
const {createLiveAgent}=require('../src/live/agent');
const {createLLM}=require('../src/llm');
const {guard,guardedDraft}=require('../src/live/guard');
const {liveSellerTurn}=require('../src/seller/live');
const quote={quote_id:'q',lead_id:'L',final_price_usd:231.2};
const gc={leadId:'L',quotes:[quote],expectedLanguage:'en'};
const good='The ticket includes founder sessions and networking. Your quote is [[PRICE:q]].';
function answer(req){const c=JSON.parse(req.messages[0].content);return {reply_text:`The ticket includes founder sessions and networking. Your quote is [[PRICE:${c.quote.quote_id}]].`,intent:'question',tier_id:null,tier_evidence:null,card_patch:{},matchmaking_slot_id:null,crm_context_en:{role:'Founder',goal:'Networking',objections:'Travel'}};}
function setup(t,opts={}){
 const l={...fixture('leads_lead_014'),deal_stage:'new',preferred_language:'en-US',also_speaks:['en-US'],...opts.lead};
 const server=createFakeServer({leads:[l],firstText:'What does the ticket include?',reply:()=> 'What about founder sessions?',...opts});
 const store=openLiveStore();t.after(()=>store.close());
 const api=createLiveApiClient({baseUrl:'https://offline.invalid',fetchImpl:server.fetch,timeoutMs:20,sleep:async()=>{}});
 const llm=createLLM({provider:'fake',responses:opts.model||answer});
 const agent=createLiveAgent({api,store,llm,now:server.now,maxTurns:opts.maxTurns??3,...opts.agent,log:()=>{}});
 return {server,store,api,llm,agent};
}
const turns=server=>server.state.sessions[0].turns.filter(t=>t.speaker==='sales_agent');
test('A7 each seller turn gets 45 seconds, not one shared call budget',async t=>{
 let server;const x=setup(t,{model:req=>{server.advance(30000);return answer(req);}});server=x.server;
 assert.deepEqual((await x.agent.pass()).errors,[]);assert.equal(turns(server).filter(t=>t.text.includes('USD')).length,3);
});
test('A7 call total is eight minutes independently of the turn cap',async t=>{
 let server;const x=setup(t,{maxTurns:30,model:req=>{server.advance(40000);return answer(req);}});server=x.server;
 await x.agent.pass();assert.equal(turns(server).filter(t=>t.text.includes('USD')).length,11);
 assert.equal(server.state.sessions[0].state,'completed');
});
test('A7 one turn timeout includes regeneration; late answer never dispatches',async t=>{
 let calls=0,resolve;const x=setup(t,{agent:{turnBudgetMs:5},model:req=>{calls++;if(calls===1)return {...answer(req),reply_text:'Your meeting is assured.'};if(calls===2)return new Promise(r=>resolve=()=>r(answer(req)));return answer(req);}});
 await x.agent.pass();assert.equal(turns(x.server).filter(t=>t.text.includes('USD')).length,0);assert.equal(x.server.state.sessions[0].state,'completed');
 resolve();await new Promise(r=>setImmediate(r));assert.equal(turns(x.server).filter(t=>t.text.includes('USD')).length,0);
});
test('A7 guard repairs only offending sentences and regeneration identifies sentence and word',async()=>{
 const bad="Meetings and investment aren't assured.",draft=`${good} ${bad}`;let reason;
 const out=await guardedDraft(draft,async r=>{reason=r;return draft;},gc,'en');
 assert.equal(out,'The ticket includes founder sessions and networking. Your quote is 231.20 USD.');
 assert.ok(String(reason).includes(bad));assert.ok(String(reason).includes('assured'));
});
for(const stem of ['vaat','taahhüt'])test(`A7 guard bans ${stem} even in denials`,()=>assert.equal(guard(`Bilet için ${stem} yok.`,{...gc,expectedLanguage:'tr'}).reason,'false_guarantee'));
test('A7 repair keeps original price marker or falls back, never silently drops the offer',async()=>{
 const draft='The ticket includes founder sessions and networking. Your assured quote is [[PRICE:q]].';
 const out=await guardedDraft(draft,async()=>draft,gc,'en');
 assert.notEqual(out,'The ticket includes founder sessions and networking.');
});
for(const [negative,positive] of [
 ['Travel and accommodation are not included.','Travel and accommodation are included.'],
 ['Uçak ve otel bilete dahil değil.','Uçak ve otel bilete dahil.'],
 ['Airfare and lodging aren’t included.','Airfare and lodging are included.'],
 ['Uçuş ve konaklama dahil değildir.','Uçuş ve konaklama dahildir.'],
 ['Travel is excluded.','The ticket covers travel.'],
])test(`A7 sentence-local travel negation: ${negative}`,()=>{
 assert.equal(guard(`Your ticket includes founder sessions. ${negative}`,{...gc,expectedLanguage:null}).ok,true);
 assert.equal(guard(`${negative} ${positive}`,{...gc,expectedLanguage:null}).reason,'ungrounded_travel_claim');
});
test('A7 prompt lists literal stems, constructive matchmaking wording and complete bilingual halves',async()=>{
 const llm=createLLM({provider:'fake',responses:answer});await liveSellerTurn({lead:{name:'Elif Yılmaz'},history:[{role:'user',content:'Summary: Cem Bilgin asks about travel.'}],quote},llm);
 const r=llm.requests[0];for(const stem of ['garanti','guarantee','kesin','söz ver','promise','assured','vaat','taahhüt'])assert.ok(r.system.includes(stem));
 assert.ok(r.system.includes('matchmaking is an application; it depends on capacity and organizer review'));
 assert.ok(r.system.includes('matchmaking başvuruya dayanır; kontenjana ve organizatör değerlendirmesine bağlıdır'));
 assert.match(r.system,/personal names/i);assert.doesNotMatch(r.messages[0].content,/Elif Yılmaz/);assert.match(r.system,/complete and equivalent/i);
});
test('A7 live dispatch removes personal-name address including summary persona name',async t=>{
 const x=setup(t,{model:req=>({...answer(req),reply_text:`${answer(req).reply_text} Görüşmek üzere Cem.`})});
 await x.agent.pass();assert.ok(x.server.state.requestLog.filter(r=>r.body.text).every(r=>!r.body.text.includes('Cem')));
});
for(const bye of ['Teşekkürler, görüşürüz.','Görüşmeyi tamamlamıştık.','Thanks, goodbye.','We already finished.'])test(`A7 written goodbye stays quiet until new content: ${bye}`,async t=>{
 const x=setup(t,{maxTurns:1});await x.agent.pass();const before=x.server.state.messages.length;
 x.server.emit('message.received','lead_014',{message_id:'bye',channel:'whatsapp',text:bye});await x.agent.pass();await x.agent.pass();assert.equal(x.server.state.messages.length,before);
 x.server.emit('message.received','lead_014',{message_id:'new',channel:'whatsapp',text:'What about the agenda?'});await x.agent.pass();assert.equal(x.server.state.messages.length,before+1);
});
test('A7 call goodbye ends immediately and suppresses followup across passes',async t=>{
 const x=setup(t,{firstText:'Teşekkürler, görüşürüz.'});await x.agent.pass();await x.agent.pass();
 assert.equal(turns(x.server).length,0);assert.equal(x.server.state.messages.length,0);assert.equal(x.server.state.sessions[0].state,'completed');
});
test('A7 request to continue in writing ends voice without another pitch',async t=>{
 const x=setup(t,{firstText:'Please send the details by email so we can continue in writing.'});await x.agent.pass();assert.equal(turns(x.server).length,0);assert.equal(x.server.state.messages.length,1);
 assert.equal(x.server.state.messages[0].channel,'email');
});
function answered(req){return {...answer(req),sales_evidence:{objection_evidence:'What does the ticket include?',answer_evidence:'The ticket includes founder sessions and networking.',readiness_evidence:''}};}
test('A7 concretely answered objection and quote get one final reserve question across channels',async t=>{
 const x=setup(t,{model:answered});await x.agent.pass();
 const texts=x.server.state.requestLog.filter(r=>r.body.text).map(r=>r.body.text);
 assert.match(texts[0],/reserve.*231\.20 USD\?$/i);assert.equal(texts.filter(s=>/reserve.*\?/i.test(s)).length,1);
 assert.deepEqual(x.store.get('work','lead_014').askedQuotes,[x.store.get('work','lead_014').quote.quote_id]);
});
test('A7 unsubstantiated answer and model purchase asks cannot bypass close gating',async t=>{
 const x=setup(t,{model:req=>({...answered(req),reply_text:`${answer(req).reply_text} Would you like to reserve your ticket?`,sales_evidence:{objection_evidence:'invented objection',answer_evidence:'invented answer',readiness_evidence:''}})});
 await x.agent.pass();assert.ok(x.server.state.requestLog.filter(r=>r.body.text).every(r=>!r.body.text.includes('reserve')));
});
test('A7 new objection after purchase ask blocks even a new quote until readiness',async t=>{
 const x=setup(t,{maxTurns:1,model:answered});await x.agent.pass();
 x.server.emit('message.received','lead_014',{message_id:'objection',channel:'whatsapp',text:'But I still worry about travel costs.'});await x.agent.pass();
 assert.equal(x.store.get('work','lead_014').awaitingReadiness,true);
 assert.equal(x.server.state.messages.filter(m=>/reserve.*\?/i.test(m.text)).length,0);
});
test('A7 unknown goal asks one short question instead of saying not stated, known budget untouched',async t=>{
 const x=setup(t,{lead:{details:{role:'Founder',primary_goal:null}},maxTurns:1,model:req=>({...answer(req),reply_text:`Your goal is not stated. ${answer(req).reply_text}`})});
 await x.agent.pass();const text=turns(x.server)[0].text;assert.doesNotMatch(text,/not stated|not specified/);assert.match(text,/What.*(?:goal|achieve).*\?/i);assert.equal((text.match(/\?/g)||[]).length,1);
});
test('A7 bilingual repair sends the complete healthy half alone through final dispatch',async t=>{
 const x=setup(t,{lead:{also_speaks:['tr-TR','en-US']},maxTurns:1,model:req=>{const c=JSON.parse(req.messages[0].content);return {...answer(req),reply_text:c.bilingual_followup?`${answer(req).reply_text}\n\nBiletiniz [[PRICE:${c.quote.quote_id}]] garanti.`:answer(req).reply_text};}});
 await x.agent.pass();assert.equal(x.server.state.messages.length,1);assert.match(x.server.state.messages[0].text,/founder sessions/);assert.doesNotMatch(x.server.state.messages[0].text,/\n\n|garanti/);
});
test('A7 bilingual unequal price markers fall back to a complete safe half',async()=>{
 const out=await guardedDraft(`${good}\n\nBilet kurucu oturumlarını ve networking alanlarını içerir.`,async()=>`${good}\n\nBilet kurucu oturumlarını ve networking alanlarını içerir.`,{...gc,bilingual:true,primaryLanguage:'en',expectedLanguage:'mixed'},'en');
 assert.equal(out,'The ticket includes founder sessions and networking. Your quote is 231.20 USD.');
});
test('A7 queued goodbye takes precedence over recovering a missing followup',async t=>{
 const x=setup(t,{maxTurns:1,faults:[{path:'/messages',status:500,code:'INTERNAL_ERROR'}]});await x.agent.pass();assert.equal(x.server.state.messages.length,0);
 x.server.emit('message.received','lead_014',{message_id:'late-bye',channel:'whatsapp',text:'Thanks, goodbye.'});await x.agent.pass();assert.equal(x.server.state.messages.length,0);
});
test('A7 goodbye arriving during drafting cancels outbound dispatch',async t=>{
 let server,sent=false;const x=setup(t,{maxTurns:1,model:req=>{if(!sent){sent=true;server.emit('message.received','lead_014',{message_id:'concurrent-bye',channel:'whatsapp',text:'We already finished.'});}return answer(req);}});server=x.server;
 await x.agent.pass();assert.equal(turns(server).length,0);assert.equal(server.state.messages.length,0);
});
test('A7 thanks plus a substantive question is answered',async t=>{
 const x=setup(t,{maxTurns:1});await x.agent.pass();const n=x.server.state.messages.length;
 x.server.emit('message.received','lead_014',{message_id:'thanks-question',channel:'whatsapp',text:'Thanks, what does the ticket include?'});await x.agent.pass();assert.equal(x.server.state.messages.length,n+1);
});
test('A7 price and healthy content survive two failed regenerations in literal bilingual paragraphs',async()=>{
 const tr='Bilet kurucu oturumlarını ve networking alanlarını içerir. Bilet teklifiniz [[PRICE:q]].';
 const draft=`${good} Meetings are not assured.\\n\\n${tr} Sonuçlar garanti değil.`;
 const context={...gc,bilingual:true,primaryLanguage:'en',expectedLanguage:'mixed'};
 const out=await guardedDraft(draft,async()=>draft,context,'en');
 assert.match(out,/founder sessions|kurucu oturumlarını/);assert.match(out,/231\.20 USD/);assert.doesNotMatch(out,/assured|garanti/);
});
test('A7 bilingual complete healthy half survives even when regeneration discards it',async()=>{
 const draft=`${good}\n\nBiletiniz [[PRICE:q]] garanti.`;
 const context={...gc,bilingual:true,primaryLanguage:'en',expectedLanguage:'mixed'};
 const out=await guardedDraft(draft,async()=> 'Your meeting is assured.',context,'en');
 assert.equal(out,'The ticket includes founder sessions and networking. Your quote is 231.20 USD.');
});
test('A7 new quote waits for readiness after a new objection, then asks only once',async t=>{
 const x=setup(t,{maxTurns:1,model:req=>{const c=JSON.parse(req.messages[0].content);return {...answered(req),sales_evidence:{...answered(req).sales_evidence,objection_evidence:c.history.filter(h=>h.role==='user').at(-1).content}};}});
 await x.agent.pass();
 const w=x.store.get('work','lead_014'),q=await x.api.quote({lead_id:'lead_014',tier_id:'pass_founder'});w.quote=q;x.store.put('work','lead_014',w);x.store.put('quote',q.quote_id,q);
 x.server.emit('message.received','lead_014',{message_id:'fresh-objection',channel:'whatsapp',text:'But I still worry about travel costs.'});await x.agent.pass();assert.doesNotMatch(x.server.state.messages.at(-1).text,/reserve/i);
 x.server.emit('message.received','lead_014',{message_id:'ready',channel:'whatsapp',text:'I am ready to proceed.'});await x.agent.pass();assert.match(x.server.state.messages.at(-1).text,/reserve.*289 USD\?$/i);
});
test('A7 equivalent bilingual sentence repairs retain both complete halves',async()=>{
 const tr='Bilet kurucu oturumlarını ve networking alanlarını içerir. Bilet teklifiniz [[PRICE:q]].';
 const draft=`${good} Meetings are not assured.\n\n${tr} Sonuçlar garanti değil.`;
 const out=await guardedDraft(draft,async()=>draft,{...gc,bilingual:true,primaryLanguage:'en',expectedLanguage:'mixed'},'en');
 assert.equal(out.split('\n\n').length,2);assert.match(out,/founder sessions/);assert.match(out,/kurucu oturumlarını/);assert.equal((out.match(/231\.20 USD/g)||[]).length,2);
});
test('A7 direct personal-name addresses and CRM names are guarded',()=>{
 for(const text of ['Görüşmek üzere Cem.','Hello Cem.','Bilet seçenekleri Elif için uygun.'])assert.equal(guard(text,{personalNames:['Elif']}).reason,'personal_name');
});
test('A7 an answered objection never gets an ask after explicit refusal',async t=>{
 const x=setup(t,{model:answered,firstText:'No thanks.'});assert.deepEqual((await x.agent.pass()).errors,[]);assert.equal(turns(x.server).length,0);assert.equal(x.server.state.messages.length,0);
});
test('A7 a failed repaired bilingual send retries identical text without drafting',async t=>{
 const x=setup(t,{lead:{also_speaks:['tr-TR','en-US']},maxTurns:1,faults:[{path:'/messages',status:500,code:'INTERNAL_ERROR'}],model:req=>{const c=JSON.parse(req.messages[0].content);return {...answer(req),reply_text:c.bilingual_followup?`${answer(req).reply_text}\n\nBiletiniz [[PRICE:${c.quote.quote_id}]] garanti.`:answer(req).reply_text};}});
 await x.agent.pass();const n=x.llm.requests.length;assert.deepEqual((await x.agent.pass()).errors,[]);assert.equal(x.llm.requests.length,n);
 const writes=x.server.state.requestLog.filter(r=>r.method==='POST'&&r.path==='/messages');assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1]);
});
