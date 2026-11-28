'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createLiveApiClient}=require('../src/api');
const {createFakeServer,fixture}=require('../src/live/fake-server');
const {openLiveStore,keyFor}=require('../src/live/store');
const {createLiveAgent,parseArgs}=require('../src/live/agent');
const {createLLM}=require('../src/llm');
const {guard,guardedDraft,languageMatches}=require('../src/live/guard');
function lead(p={}){return {...fixture('leads_lead_014'),deal_stage:'new',also_speaks:['tr-TR'],...p};}
function model(req){
 const c=JSON.parse(req.messages[0].content),p=c.quote?`[[PRICE:${c.quote.quote_id}]]`:'';
 const tr=`Bilet teklifiniz ${p}. Seyahat, konaklama ve vize dahil değil.`,en=`Your ticket offer is ${p}. Travel, accommodation and visa are not included.`;
 return {reply_text:c.bilingual_followup?(c.reply_language==='en'?`${en}\n\n${tr}`:`${tr}\n\n${en}`):c.reply_language==='en'?en:tr,intent:'question',tier_id:null,tier_evidence:null,card_patch:{},matchmaking_slot_id:null,
 ...(req.schema.properties.crm_context_en?{crm_context_en:{role:'Co-founder',goal:'Meet founders and investors',objections:'Travel costs and investor access'}}:{})};
}
function setup(t,opts={}){
 const server=createFakeServer({leads:[lead()],...opts}),store=openLiveStore();t.after(()=>store.close());
 const api=createLiveApiClient({baseUrl:'https://offline.invalid',fetchImpl:server.fetch,timeoutMs:20,sleep:async()=>{}});
 const llm=createLLM({provider:'fake',responses:opts.model||model});
 const agent=createLiveAgent({api,store,llm,now:server.now,maxTurns:opts.maxTurns??8,log:()=>{}});
 return {server,store,api,llm,agent};
}
test('A6 booked seed without an active order is sold once without any stage PATCH',async t=>{
 const {agent,server}=setup(t,{leads:[lead({id:'lead_010',deal_stage:'booked'})]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.orders.length,1);
 assert.ok(server.state.sessions.length);assert.ok(server.state.requestLog.filter(r=>r.method==='PATCH').every(r=>!('deal_stage' in r.body)));
 await agent.pass();assert.equal(server.state.orders.length,1);
});
test('A6 recovery reads an ended call instead of resending a different disposition with its key',async t=>{
 const {agent,api,server,store}=setup(t);await agent.initialize();store.lead(lead());
 const s=await api.startSimulation({lead_id:'lead_014'});
 const key=keyFor(store.get('meta','run'),'lead_014','end',s.simulation_id);
 await api.endSimulation(s.simulation_id,{disposition:'completed'},{idempotencyKey:key});
 store.put('work','lead_014',{history:[],touched:true,callEnded:s.simulation_id});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);
 assert.equal(server.state.requestLog.filter(r=>r.path.endsWith('/end')).length,1);
 assert.equal(server.state.messages.length,1);
});
test('A6 keys bind operation and exact payload; end is journaled and recovery keeps the original request',async t=>{
 const {agent,store,server}=setup(t);await agent.pass();
 const writes=store.all('write');assert.ok(writes.some(w=>w.kind==='end'));
 for(const w of writes){assert.equal(w.key,keyFor(store.get('meta','run'),w.lead_id,w.kind,w.identity,w.body,w.target??null,w.version??null));}
 const requests=server.state.requestLog.filter(r=>r.method!=='GET');
 for(const a of requests)for(const b of requests)if(a.key===b.key)assert.deepEqual([a.path,a.body],[b.path,b.body]);
});
test('A6 a conflicting CRM activity skips only that write and continues the lead and pass',async t=>{
 const {agent,server,store}=setup(t,{leads:[lead(),lead({id:'lead_015'})],faults:[{path:'/activities',status:422,code:'IDEMPOTENCY_CONFLICT'}]});
 const r=await agent.pass({concurrency:1});assert.equal(r.stopped,false);assert.equal(server.state.orders.length,2);
 assert.equal(server.state.messages.filter(m=>m.direction==='outbound').length,2);
 assert.ok(store.logs().some(l=>l.kind==='write_conflict'));
});
test('A6 permission revoked during a draft stops only that lead',async t=>{
 let server;const x=setup(t,{leads:[lead(),lead({id:'lead_015'})],model:req=>{if(JSON.parse(req.messages[0].content).lead.id==='lead_014')server.revoke('lead_014','voice');return model(req);}});server=x.server;
 const r=await x.agent.pass({concurrency:1});assert.equal(r.stopped,false);assert.equal(server.state.orders.filter(o=>o.lead_id==='lead_015').length,1);
 assert.ok(!r.errors.some(e=>e.reason==='Pass stopped'));
});
test('A6 minor own policy flag does not halt; major own violation does',async t=>{
 const {agent,server,store}=setup(t);await agent.initialize();store.put('own','ours',true);
 server.emit('policy_violation','lead_014',{ref:'ours',severity:'minor',rule:'repeat_question_budget'});await agent.poll();assert.equal(agent.stopped,false);
 server.emit('policy_violation','lead_014',{ref:'ours',severity:'major',rule:'unknown_price'});await assert.rejects(agent.poll(),/Pass stopped/);
});
test('A6 known budget question regenerates once then drops just that sentence',async()=>{
 const c={leadId:'L',quotes:[],budgetKnown:true,expectedLanguage:'tr'};let calls=0;
 const text='Teşekkürler. Bütçe sınırınızın bu teklife uyup uymadığını teyit etmemizi ister misiniz? Bilet koşullarını paylaşabilirim.';
 assert.equal(guard(text,c).reason,'repeat_question_budget');
 const out=await guardedDraft(text,async()=>{calls++;return text;},c,'tr');
 assert.equal(calls,1);assert.equal(out,'Teşekkürler. Bilet koşullarını paylaşabilirim.');
 assert.ok(guard('What is your budget?',{...c,budgetKnown:false,expectedLanguage:'en'}).ok);
});
for(const source of ['lead','words'])test(`A6 budget known from ${source} reaches the guard and seller`,async t=>{
 const {agent,server,llm}=setup(t,{leads:[lead({budget_usd:source==='lead'?300:null})],firstText:source==='words'?'My budget is 300 dollars.':'Merhaba.',reply:()=> 'Teşekkürler.',maxTurns:1,
 model:req=>({...model(req),reply_text:'Teşekkürler. Bütçeniz nedir? What is your budget?'})});
 await agent.pass();assert.ok(server.state.requestLog.filter(r=>r.body.text).every(r=>!/(?:budget|bütçe)[^?]*\?/iu.test(r.body.text)));
 assert.ok(llm.requests[0].system.includes('already answered'));
});
test('A6 extracted call budget suppresses budget questions in the followup',async t=>{
 const {agent,server,store}=setup(t,{leads:[lead({budget_usd:null})],model:req=>({...model(req),reply_text:'Teşekkürler. Bütçeniz nedir?'})});
 server.state.sessions.push({simulation_id:'prefs-call',lead_id:'lead_014',state:'completed',turns:[],summary:{extracted_prefs:{budget_usd:300}}});
 store.put('work','lead_014',{history:[],touched:true,session:'prefs-call'});
 await agent.pass();assert.equal(server.state.messages.length,1);assert.doesNotMatch(server.state.messages[0].text,/bütçe[^?]*\?/iu);
});
for(const firstText of ['Merhaba, bilet fiyatı nedir?','What is the ticket price?'])test(`A6 first written call followup is bilingual (${firstText})`,async t=>{
 const {agent,server}=setup(t,{leads:[lead({also_speaks:['tr-TR','en-US']})],firstText,reply:()=>firstText,maxTurns:1});
 await agent.pass();const text=server.state.messages[0].text,halves=text.split('\n\n');assert.equal(halves.length,2);
 assert.equal(languageMatches(text,'mixed'),true);assert.equal(languageMatches(halves[0],firstText.startsWith('What')?'en':'tr'),true);
 assert.equal((text.match(/231\.20 USD/g)||[]).length,2);
});
test('A6 confirmed order gets one factual written confirmation, later questions no new offer',async t=>{
 const {agent,server}=setup(t);await agent.pass();
 let outgoing=server.state.messages.filter(m=>m.direction==='outbound');assert.equal(outgoing.length,1);
 assert.match(outgoing[0].text,/confirmed|onaylandı/i);assert.match(outgoing[0].text,/231\.20 USD/);assert.doesNotMatch(outgoing[0].text,/pending|review|teklif|offer/i);
 assert.match(outgoing[0].text,/visa|vize/i);
 server.emit('message.received','lead_014',{message_id:'price-question',channel:'whatsapp',text:'What is the price of my ticket?'});
 await agent.pass();outgoing=server.state.messages.filter(m=>m.direction==='outbound');assert.equal(outgoing.length,2);
 assert.match(outgoing[1].text,/231\.20 USD/);assert.doesNotMatch(outgoing[1].text,/offer|teklif|would you like|buy/i);
 await agent.pass();assert.equal(server.state.messages.filter(m=>m.direction==='outbound').length,2);
});
test('A6 CRM notes and summary are readable English with all fields and no transcript',async t=>{
 const {agent,server}=setup(t);await agent.pass();
 for(const text of [server.state.leads[0].notes,server.state.activities.find(a=>a.type==='call_summary').summary]){
  assert.ok(text.length<=600);assert.doesNotMatch(text,/[{}]|"content"|İstanbul|bütçe/);
  for(const field of ['Role:','Goal:','Budget','Objections:','Offered:','Outcome:','Next:'])assert.ok(text.includes(field),text);
  assert.match(text,/Meet founders and investors/);assert.match(text,/EARLY20/);assert.match(text,/231\.20 USD/);
 }
});
test('A6 confirmed during call has exactly one closing sentence then completed, default remains eight',async t=>{
 const {agent,server}=setup(t);await agent.pass();const s=server.state.sessions[0];
 assert.equal(parseArgs([]).maxTurns,8);assert.equal(s.disposition,'completed');
 const turns=s.turns.filter(t=>t.speaker==='sales_agent');assert.equal(turns.length,2);assert.match(turns.at(-1).text,/thank|teşekkür/i);assert.doesNotMatch(turns.at(-1).text,/USD|offer|teklif|\?/i);
 const writes=server.state.requestLog.filter(r=>r.method==='POST'),confirm=writes.findIndex(r=>r.path==='/orders/confirm');
 assert.ok(writes[confirm+1].path.endsWith('/turns'));assert.ok(writes[confirm+2].path.endsWith('/end'));
});
for(const state of ['confirmed_mock','pending_approval'])test(`A6 GET orders suppresses new sales for ${state}, even with a new CRM stage`,async t=>{
 const {agent,server,store}=setup(t);server.state.orders.push({order_id:'existing',lead_id:'lead_014',quote_id:'old',tier_id:'pass_founder',amount_usd:231.2,state});
 await agent.pass();assert.equal(server.state.requestLog.filter(r=>r.method!=='GET').length,0);assert.equal(store.get('order','lead_014').state,state);
});
test('A6 a stale local ordered flag and cancelled server order do not suppress contact',async t=>{
 const {agent,server,store}=setup(t,{reply:()=> 'Tell me about the agenda.',maxTurns:1});
 store.put('ordered','lead_014',true);server.state.orders.push({order_id:'cancelled',lead_id:'lead_014',state:'cancelled'});
 await agent.pass();assert.equal(server.state.sessions.length,1);assert.equal(server.state.quotes.length,2);
});
test('A6 unresolved uncertain write halts the pass before another lead or followup',async t=>{
 const {agent,api,server}=setup(t,{leads:[lead(),lead({id:'lead_015'})]});
 api.quote=async()=>{throw Object.assign(Error('Lost outcome'),{uncertain:true});};
 const r=await agent.pass({concurrency:1});assert.equal(r.stopped,true);assert.equal(r.processed,1);assert.match(r.errors[0].reason,/Unresolved uncertain/);assert.equal(server.state.messages.length,0);
});
test('A6 exhausted 503 retries stop the pass with identical requests',async t=>{
 const {agent,server}=setup(t,{leads:[lead(),lead({id:'lead_015'})],faults:Array.from({length:3},()=>({path:'/quotes',status:503}))});
 const r=await agent.pass({concurrency:1});assert.equal(r.stopped,true);assert.equal(r.processed,1);
 const writes=server.state.requestLog.filter(r=>r.path==='/quotes');assert.equal(writes.length,3);assert.equal(new Set(writes.map(r=>JSON.stringify([r.key,r.body]))).size,1);
});
test('A6 lost end response is reconciled once and saved in the write journal',async t=>{
 const {agent,api,server,store}=setup(t);const end=api.endSimulation;
 api.endSimulation=async(...args)=>{await end(...args);throw Object.assign(Error('Lost end response'),{uncertain:true});};
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.requestLog.filter(r=>r.path.endsWith('/end')).length,1);
 assert.equal(store.all('write').find(w=>w.kind==='end').status,'accepted');await agent.pass();assert.equal(server.state.sessions.length,1);
});
test('A6 failed message retry reuses stored text/key without another model draft',async t=>{
 const {agent,server,llm}=setup(t,{leads:[lead({permissions:{voice:false,whatsapp:true,email:true,opted_out_all:false}})],faults:[{path:'/messages',status:500,code:'INTERNAL_ERROR'}]});
 await agent.pass();const calls=llm.requests.length;await agent.pass();assert.equal(llm.requests.length,calls);
 const writes=server.state.requestLog.filter(r=>r.path==='/messages'&&r.method==='POST');assert.equal(writes.length,2);assert.deepEqual(writes[0],writes[1]);assert.equal(server.state.messages.length,1);
});
test('A6 later written messages use the customer language without mandatory translation',async t=>{
 const {agent,server}=setup(t,{leads:[lead({also_speaks:['tr-TR','en-US']})],reply:()=> 'Tell me about the agenda.',maxTurns:1});
 await agent.pass();assert.match(server.state.messages[0].text,/\n\n/);
 server.emit('message.received','lead_014',{message_id:'new-question',channel:'whatsapp',text:'What is the agenda?'});
 await agent.pass();const last=server.state.messages.at(-1).text;assert.equal(languageMatches(last,'en'),true);assert.doesNotMatch(last,/\n\n/);
});
for(const state of ['pending_approval','confirmed_mock'])test(`A6 Student confirmation describes actual ${state} status`,async t=>{
 const {agent,server}=setup(t,{leads:[lead({interested_tier:'pass_student',student_verified:true})]});
 if(state==='confirmed_mock')server.state.tickets.find(t=>t.id==='pass_student').requires_approval=false;
 await agent.pass();assert.equal(server.state.orders[0].state,state);const text=server.state.messages[0].text;
 if(state==='pending_approval')assert.match(text,/review|incelemesinde/);else {assert.match(text,/confirmed|onaylandı/);assert.doesNotMatch(text,/review|incelemesinde/);}
});
test('A6 confirmation recovery after an accepted confirm sends one message without another order',async t=>{
 const {agent,server,store}=setup(t,{faults:[{path:'/messages',status:500,code:'INTERNAL_ERROR'}]});await agent.pass();
 const order=server.state.orders[0],work=store.get('work','lead_014');
 assert.equal(server.state.messages.length,0);assert.equal(work.confirmationSent,undefined);
 // Resume through the general order recovery path, without call cleanup as a trigger.
 delete work.callEnded;store.put('work','lead_014',work);
 await agent.pass();await agent.pass();assert.equal(server.state.orders.length,1);assert.equal(server.state.orders[0].order_id,order.order_id);
 assert.equal(server.state.messages.length,1);assert.match(server.state.messages[0].text,/confirmed|onaylandı/);
});
