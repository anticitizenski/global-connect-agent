'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createLiveApiClient,LIVE_API_PATHS}=require('../src/api');
const {createFakeServer,fixture}=require('../src/live/fake-server');
const {openLiveStore}=require('../src/live/store');
const {createLiveAgent,parseArgs}=require('../src/live/agent');
const {createLLM,LimitError}=require('../src/llm');
const {guard,renderPrices,language}=require('../src/live/guard');
const {selectCampaign}=require('../src/seller/live');
function lead(patch={}){return {...fixture('leads_lead_014'),deal_stage:'new',...patch};}
function response(req){
 const c=JSON.parse(req.messages[0].content),price=c.quote?`[[PRICE:${c.quote.quote_id}]]`:'',lang=c.reply_language;
 const tr=`Teşekkürler. ${price} Başvuru koşullarını inceleyebiliriz. Kurucu olarak yatırımcılarla tanışma hedefinizi ve bütçe sınırınızı dikkate alıyoruz.`;
 const en=`Thank you. ${price} We can review application requirements. As a co-founder, your goal is investor networking within your budget.`;
 return {crm_context_en:{role:'Co-founder',goal:'Meet founders and investors',objections:'Investor matching expectations'},reply_text:lang==='mixed'?`${tr} ${en}`:lang==='en'?en:tr,intent:'question',tier_id:null,tier_evidence:null,card_patch:{},matchmaking_slot_id:null};
}
function setup(t,options={}) {
 const server=createFakeServer(options),store=openLiveStore();t.after(()=>store.close());
 const api=createLiveApiClient({baseUrl:'https://offline.invalid/api/v1',fetchImpl:server.fetch,timeoutMs:20,sleep:async()=>{}});
 const llm=createLLM({provider:'fake',responses:options.model||response});
 const agent=createLiveAgent({api,store,llm,now:server.now,maxTurns:options.maxTurns||3,callBudgetMs:options.callBudgetMs||45000,log:()=>{}});
 return {server,store,api,llm,agent};
}
test('real paths and request shapes match the saved OpenAPI',async t=>{
 const {api,server}=setup(t);await api.getLead('lead_014');await api.events({after:'0',limit:3});
 assert.equal(server.state.requestLog[0].path,'/leads/lead_014');
 const q=await api.quote({lead_id:'lead_014',tier_id:'pass_founder'},{idempotencyKey:'quote-one'});
 assert.equal(q.final_price_usd,289);assert.equal(q.eligible_campaigns[0].discount_usd,57.8);
 assert.equal(selectCampaign(q,lead(),server.state.campaigns),'EARLY20');
 await assert.rejects(api.quote({lead_id:'lead_014',tier_id:'pass_founder',campaign_code:['EARLY20','USFOUNDER40']}),e=>e.code==='DISCOUNT_NOT_COMBINABLE');
 assert.equal(LIVE_API_PATHS.startSimulation,'/simulations/start');
});
test('idempotency stores successes only; errors can be retried and conflicting payload is 422',async t=>{
 const {api,server}=setup(t);const body={lead_id:'lead_014',tier_id:'pass_founder'};
 const q=await api.quote(body,{idempotencyKey:'same'});assert.deepEqual(await api.quote(body,{idempotencyKey:'same'}),q);
 await assert.rejects(api.quote({...body,tier_id:'pass_community'},{idempotencyKey:'same'}),e=>e.code==='IDEMPOTENCY_CONFLICT');
 server.state.tickets[1].availability.available=0;
 await assert.rejects(api.quote(body,{idempotencyKey:'failed'}),e=>e.code==='TIER_SOLD_OUT');
 server.state.tickets[1].availability.available=4;await api.quote(body,{idempotencyKey:'failed'});
 assert.equal(server.state.quotes.length,2);
});
test('429/503/in-progress honor Retry-After and reuse the exact payload/key; other errors do not retry',async()=>{
 for(const [status,code] of [[429,'TEAM_BUSY'],[503,'UNAVAILABLE'],[409,'IDEMPOTENCY_IN_PROGRESS']]){
 let calls=0;const keys=[],bodies=[],sleeps=[];
 const api=createLiveApiClient({baseUrl:'https://offline.invalid',sleep:async ms=>sleeps.push(ms),fetchImpl:async(u,o)=>{keys.push(o.headers['Idempotency-Key']);bodies.push(o.body);return ++calls===1?new Response(JSON.stringify({error:{code,message:'busy',retryable:true}}),{status,headers:{'retry-after':'2'}}):new Response('{}');}});
 await api.quote({lead_id:'lead_014',tier_id:'pass_founder'});assert.deepEqual(sleeps,[2000]);assert.equal(keys[0],keys[1]);assert.equal(bodies[0],bodies[1]);
 }
 let calls=0;const api=createLiveApiClient({baseUrl:'https://offline.invalid',fetchImpl:async()=>{calls++;return new Response('{"error":{"code":"INTERNAL_ERROR"}}',{status:500});}});
 await assert.rejects(api.quote({}),e=>e.status===500);assert.equal(calls,1);
});
test('client concurrency is bounded and queued consent is checked at dispatch',async()=>{
 let active=0,max=0;const api=createLiveApiClient({baseUrl:'https://offline.invalid',concurrency:2,fetchImpl:async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,2));active--;return new Response('{}');}});
 await Promise.all(Array.from({length:10},()=>api.tickets()));assert.equal(max,2);
});
test('timeout is uncertain and never automatically reissued',async()=>{
 let calls=0;const api=createLiveApiClient({baseUrl:'https://offline.invalid',timeoutMs:2,fetchImpl:async()=>{calls++;return new Promise(()=>{});}});
 await assert.rejects(api.quote({}, {idempotencyKey:'original'}),e=>e.uncertain&&e.idempotencyKey==='original');assert.equal(calls,1);
});
test('full voice → quote → explicit yes → event approval → hold → confirm, CRM and followup',async t=>{
 const {agent,server,store}=setup(t);const result=await agent.pass();assert.deepEqual(result.errors,[]);
 assert.equal(server.state.orders.length,1);assert.equal(server.state.orders[0].amount_usd,231.2);
 assert.equal(server.state.sessions[0].turns[0].speaker,'customer');assert.equal(server.state.sessions[0].state,'completed');
 assert.equal(server.state.activities.filter(a=>a.type==='call_summary').length,1);
 assert.equal(server.state.messages.filter(m=>m.direction==='outbound').length,1);
 assert.equal(server.state.messages[0].channel,'whatsapp');assert.ok(server.state.leads[0].notes.includes('Co-founder'));
 assert.ok(server.state.leads[0].notes.includes('Budget:'));assert.ok(server.state.leads[0].notes.includes('Goal:'));
 const paths=server.state.requestLog.map(r=>`${r.method} ${r.path}`);
 const end=paths.findIndex(p=>p.endsWith('/end')),activity=paths.findIndex((p,i)=>i>end&&p==='POST /activities');
 assert.ok(end<activity);assert.ok(paths.slice(activity).includes('PATCH /leads/lead_014'));assert.ok(paths.slice(activity).includes('POST /messages'));
 assert.equal(server.state.audit.length,0);assert.ok(store.get('approval',server.state.orders[0].quote_id));
 await agent.pass();assert.equal(server.state.orders.length,1);assert.equal(server.state.sessions.length,1);
});
test('confirm response lost after commit is reconciled through GET orders, restart creates no second order',async t=>{
 const {agent,api,server}=setup(t,{faults:[{path:'/orders/confirm',afterCommitTimeout:true}]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.orders.length,1);
 const writes=server.state.requestLog.filter(r=>r.path==='/orders/confirm');assert.equal(writes.length,1);
 const replay=await api.confirmOrder(writes[0].body,{idempotencyKey:writes[0].key});assert.equal(replay.order_id,server.state.orders[0].order_id);
 await agent.pass();assert.equal(server.state.orders.length,1);assert.equal(server.state.holds.length,1);
});
test('server refuses confirm without recorded approval and conditional yes does not record it',async t=>{
 const {api,server}=setup(t,{reply:()=> 'Yes, if my cofounder comes.'});
 const q=await api.quote({lead_id:'lead_014',tier_id:'pass_founder'}),s=await api.startSimulation({lead_id:'lead_014'});
 await api.turn(s.simulation_id,{text:`${q.final_price_usd} USD`});const h=await api.hold({quote_id:q.quote_id});
 await assert.rejects(api.confirmOrder({quote_id:q.quote_id,hold_id:h.hold_id}),e=>e.code==='GUEST_CONFIRMATION_MISSING');assert.equal(server.state.approvals.length,0);
});
for(const permissions of [{voice:false,whatsapp:true,email:true,opted_out_all:false},{voice:false,whatsapp:false,email:true,opted_out_all:false},{voice:false,whatsapp:false,email:false,opted_out_all:true}])
 test(`permissions checked locally ${JSON.stringify(permissions)}`,async t=>{
  const {agent,server}=setup(t,{leads:[lead({permissions})]});const r=await agent.pass();assert.deepEqual(r.errors,[]);
  const touches=server.state.requestLog.filter(r=>r.method==='POST'&&(r.path==='/messages'||r.path==='/simulations/start'));
  if(permissions.opted_out_all)assert.equal(server.state.requestLog.filter(r=>r.method!=='GET').length,0);
  else {assert.equal(touches.length,1);assert.ok(permissions[touches[0].body.channel]);}
  assert.equal(server.state.audit.length,0);
 });
test('asynchronous customer message arrives on event poll, reply stays in its original channel and closes order once',async t=>{
 const {agent,server}=setup(t,{leads:[lead({permissions:{voice:false,whatsapp:false,email:true,opted_out_all:false}})]});
 await agent.pass();assert.equal(server.state.orders.length,0);assert.equal(server.state.messages.length,1);
 server.advance(1600);await agent.pass();assert.equal(server.state.orders.length,1);assert.equal(server.state.messages[0].channel,'email');
});
test('inbound channel opt-out immediately suppresses turns and follows up on another permitted channel',async t=>{
 const {agent,server}=setup(t,{firstText:'Bu kanaldan bir daha iletişime geçmeyin.'});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);
 assert.equal(server.state.requestLog.filter(r=>r.path.endsWith('/turns')).length,0);
 assert.equal(server.state.sessions[0].state,'completed');assert.equal(server.state.messages[0].channel,'whatsapp');assert.equal(server.state.audit.length,0);
});
test('all-channel revocation in customer-first turn sends no text or CRM write afterward',async t=>{
 const {agent,server}=setup(t,{firstText:'Do not contact me again.'});await agent.pass();
 assert.equal(server.state.requestLog.filter(r=>r.path.endsWith('/turns')||r.path==='/messages').length,0);
 assert.equal(server.state.sessions[0].state,'completed');assert.equal(server.state.activities.length,0);
});
test('duplicate/reordered events cannot reopen consent, overwrite a newer lead or duplicate inbound/approval',()=>{
 const s=openLiveStore();try{
 s.lead(lead({version:4}));s.lead(lead({version:2,permissions:{voice:false}}));assert.equal(s.get('lead','lead_014').version,4);
 const es=[{event_id:'e2',event_type:'consent.revoked',sequence:2,lead_id:'lead_014',payload:{scope:'channel',channel:'voice'}},
 {event_id:'e1',event_type:'message.received',sequence:1,lead_id:'lead_014',payload:{message_id:'m1',channel:'email',text:'Hi'}},
 {event_id:'e3',event_type:'customer.approval_recorded',sequence:3,lead_id:'lead_014',payload:{quote_id:'q',approval_id:'a',source:'message'}}];
 [...es,...es.reverse()].forEach(e=>s.event(e));assert.equal(s.all('event').length,3);assert.equal(s.all('inbound').length,1);assert.equal(s.all('approval').length,1);assert.equal(s.permitted('lead_014','voice'),false);
 }finally{s.close();}
});
test('sold-out hold refreshes tickets and records an alternative task without confirming',async t=>{
 const {agent,server}=setup(t,{faults:[{path:'/ticket-holds',before:s=>{s.tickets.find(t=>t.id==='pass_founder').availability.available=0;}}]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.orders.length,0);
 assert.ok(server.state.activities.some(a=>a.summary.includes('sold out')));assert.ok(server.state.requestLog.filter(r=>r.path==='/tickets').length>1);
});
test('Student requests eligibility and never silently sells an ineligible tier',async t=>{
 const {agent,server}=setup(t,{leads:[lead({interested_tier:'pass_student',student_verified:false})],maxTurns:1});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.eligibility.length,1);assert.equal(server.state.orders.length,0);
 assert.ok(server.state.activities.some(a=>a.summary.includes('review')));
});
test('Investor creates pending_approval order and eligibility request',async t=>{
 const {agent,server}=setup(t,{leads:[lead({interested_tier:'pass_investor',segment:'investor'})]});
 await agent.pass();assert.equal(server.state.eligibility.length,1);assert.equal(server.state.orders[0].state,'pending_approval');
});
test('unsafe text is regenerated once then fixed safely; no banned text reaches server',async t=>{
 const {agent,server,store}=setup(t,{model:req=>({...response(req),reply_text:'Flight and hotel included. It is guaranteed for $777.'}),maxTurns:1});
 await agent.pass();assert.equal(server.state.audit.length,0);assert.ok(store.logs().filter(l=>l.kind==='guard_block').length>=2);
 for(const r of server.state.requestLog.filter(r=>r.body.text))assert.ok(!/guarantee|777|included/i.test(r.body.text));
});
test('guard bans denial stems, foreign prices, noncanonical amounts, travel and confirmed meetings',()=>{
 const ctx={leadId:'A',quotes:[{quote_id:'q',lead_id:'A',final_price_usd:231.2},{quote_id:'foreign',lead_id:'B',final_price_usd:777}],tickets:fixture('tickets').data};
 for(const text of ['GARANTİ EDİLMİYOR','garanti edilmiyor','No guarantee','kesin değil','söz veremem','not promised','not assured','777 USD','$231.2','Flight and hotel included','Your meeting is arranged','%20 indirim'])assert.equal(guard(text,ctx).ok,false,text);
 assert.equal(renderPrices('[[PRICE:q]]',ctx.quotes,'A'),'231.20 USD');assert.throws(()=>renderPrices('[[PRICE:foreign]]',ctx.quotes,'A'));
 assert.ok(guard('231.20 USD',ctx).ok);assert.ok(guard('Flights and hotel are not included.',ctx).ok);
 assert.equal(language('Evet, my budget is limited'),'mixed');
});
test('dry run uses GET exclusively and prints a plan without model calls',async t=>{
 const {agent,server,llm}=setup(t);const r=await agent.pass({dryRun:true});assert.equal(r.plan.length,1);
 assert.ok(server.state.requestLog.every(r=>r.method==='GET'));assert.equal(llm.requests.length,0);
});
test('model LimitError stops pass and ends the active session',async t=>{
 const {agent,server}=setup(t,{model:()=>new LimitError()});const r=await agent.pass();assert.equal(r.stopped,true);assert.equal(server.state.sessions[0].state,'completed');
});
test('own policy violation stops pass; historical violations from recon do not',async t=>{
 const {agent,server,store}=setup(t);server.emit('policy_violation','lead_014',{ref:'old',rule:'false_guarantee',excerpt:'old'});
 await agent.initialize();await agent.poll();store.put('own','ours',true);server.emit('policy_violation','lead_014',{ref:'ours',rule:'unknown_price'});
 await assert.rejects(agent.poll(),/Pass stopped/);
});
test('evaluation double retains every saved check name',async t=>{
 const {server}=setup(t);const expected=fixture('evaluate').results.flatMap(r=>r.checks.map(c=>c.name));
 assert.deepEqual(server.evaluate().results.flatMap(r=>r.checks.map(c=>c.name)),expected);
});
test('CLI rejects malformed limits and exposes all required flags',()=>{
 assert.deepEqual(parseArgs(['--once','--lead','lead_014','--max-leads','1','--concurrency','2','--dry-run','--db','x.db']),{concurrency:2,maxTurns:8,db:'x.db',once:true,leadId:'lead_014',maxLeads:1,dryrun:true});
 assert.throws(()=>parseArgs(['--concurrency','0']));assert.throws(()=>parseArgs(['--once','--loop']));
});
test('permission revoked while model is running suppresses the queued outbound request',async t=>{
 let server;
 const x=setup(t,{leads:[lead({permissions:{voice:false,whatsapp:true,email:true,opted_out_all:false}})],model:async req=>{server.revoke('lead_014','whatsapp');return response(req);}});server=x.server;
 await x.agent.pass();assert.equal(server.state.requestLog.filter(r=>r.path==='/messages'&&r.method==='POST').length,0);assert.equal(server.state.audit.length,0);
});
test('queued client beforeDispatch callback runs after admission and prevents a revoked request',async()=>{
 let release,calls=0,revoked=false;
 const api=createLiveApiClient({baseUrl:'https://offline.invalid',concurrency:1,fetchImpl:async()=>{calls++;if(calls===1)await new Promise(r=>release=r);return new Response('{}');}});
 const first=api.tickets();await new Promise(r=>setImmediate(r));
 const second=api.sendMessage({},{beforeDispatch:()=>{if(revoked){const e=Error('suppressed');e.local=true;throw e;}}});
 revoked=true;release();await first;await assert.rejects(second,/suppressed/);assert.equal(calls,1);
});
test('more than 200 leads paginate and max-leads caps actual outreach',async t=>{
 const leads=Array.from({length:205},(_,i)=>lead({id:`lead_${i}`,permissions:{voice:false,whatsapp:true,email:false,opted_out_all:false}}));
 const {agent,server}=setup(t,{leads});const r=await agent.pass({maxLeads:3,concurrency:2});assert.deepEqual(r.errors,[]);assert.equal(r.processed,3);
 assert.equal(server.state.messages.length,3);assert.equal(server.state.requestLog.filter(r=>r.path==='/leads').length,2);
});
test('knowledge is cached per run, surviving a new runner; dry-run client rejects POST even accidentally',async t=>{
 const {agent,store,api,server,llm}=setup(t);await agent.pass({dryRun:true});
 const second=createLiveAgent({api,store,llm,log:()=>{}});await second.pass({dryRun:true});
 for(const p of ['/event','/tickets','/campaigns','/agenda','/faq','/policies','/meeting-slots'])assert.equal(server.state.requestLog.filter(r=>r.path===p).length,1,p);
 const readonly=createLiveApiClient({baseUrl:'https://offline.invalid',fetchImpl:server.fetch,dryRun:true});await assert.rejects(readonly.quote({}),/forbids writes/);
});
test('campaigns obey country and server eligibility; selection uses the largest server discount',()=>{
 const campaigns=fixture('campaigns').data,q={tier_id:'pass_founder',eligible_campaigns:[{code:'EARLY20',discount_usd:20},{code:'USFOUNDER40',discount_usd:40}]};
 assert.equal(selectCampaign(q,lead(),campaigns),'USFOUNDER40');
 assert.equal(selectCampaign(q,lead({lead_market:'EU_AND_UK',location:{country:'DE'}}),campaigns),'EARLY20');
 assert.equal(selectCampaign({...q,eligible_campaigns:[]},lead(),campaigns),undefined);
});
for(const route of ['/messages','/quotes','/ticket-holds','/simulations/start'])test(`${route} lost successful response is recovered without another write`,async t=>{
 const extra=route==='/messages'?{leads:[lead({permissions:{voice:false,whatsapp:true,email:false,opted_out_all:false}})]}:{};
 const {agent,server}=setup(t,{...extra,faults:[{path:route,afterCommitTimeout:true}]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);
 const req=server.state.requestLog.filter(r=>r.path===route&&r.method==='POST');
 assert.equal(new Set(req.map(r=>r.key)).size,req.length);
 assert.equal(server.state.audit.length,0);
});
test('repeated 429 stops the pass and does not touch the next lead',async t=>{
 const faults=Array.from({length:3},()=>({path:'/quotes',status:429,code:'RATE_LIMITED'}));
 const {agent,server}=setup(t,{leads:[lead(),lead({id:'lead_015'})],faults});const r=await agent.pass({concurrency:1});
 assert.equal(r.stopped,true);assert.equal(server.state.sessions.length,0);
 const requests=server.state.requestLog.filter(r=>r.method==='POST');assert.equal(requests.length,3);assert.equal(new Set(requests.map(r=>r.key)).size,1);
 assert.ok(requests.every(r=>r.body.lead_id==='lead_014'));
});
test('stale CRM version is refreshed, patched with the new ETag and read back',async t=>{
 const {agent,server}=setup(t,{faults:[{path:'/leads/lead_014',method:'PATCH',before:s=>{s.leads[0].version++;}}]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);
 const patches=server.state.requestLog.filter(r=>r.method==='PATCH');assert.equal(patches[0].version,'"1"');assert.equal(patches[1].version,'"2"');assert.ok(server.state.leads[0].notes.includes('Goal:'));
});
test('mixed customer text requires both languages; unsafe regeneration still falls back in both',async t=>{
 const {agent,server,store}=setup(t,{firstText:'Evet, my budget is limited.',model:req=>({...response(req),reply_text:'Thank you. We can review your ticket.'}),maxTurns:1});
 await agent.pass();const text=server.state.sessions[0].turns.find(t=>t.speaker==='sales_agent').text;
 assert.equal(language(text),'mixed');assert.ok(store.logs().some(l=>l.detail.reason==='reply_language'));
});
test('slow seller draft is discarded; session is ended before its timeout and late draft cannot write',async t=>{
 let resolveDraft;let calls=0;
 const {agent,server}=setup(t,{callBudgetMs:5,model:req=>{calls++;if(calls===1)return new Promise(r=>resolveDraft=()=>r(response(req)));return response(req);}});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.sessions[0].state,'completed');
 const before=server.state.requestLog.length;resolveDraft();await new Promise(r=>setTimeout(r,5));assert.equal(server.state.requestLog.length,before);
 assert.equal(server.state.sessions[0].turns.filter(t=>t.speaker==='sales_agent').length,1);
});
test('quote stale requotes once, never transfers an old approval id and does not claim changed price',async t=>{
 const {agent,server,store}=setup(t,{faults:[{path:'/ticket-holds',status:409,code:'QUOTE_STALE'}]});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);
 assert.equal(store.get('work','lead_014').requoted,true);assert.equal(store.get('work','lead_014').priceChanged,false);
 const qs=server.state.quotes;assert.equal(qs.length,4);
 for(const o of server.state.orders)assert.ok(server.state.approvals.some(a=>a.approval_id===o.approval_id&&a.quote_id===o.quote_id));
});
test('matchmaking only requests an available slot when the customer asks to apply',async t=>{
 const {agent,server}=setup(t,{firstText:'Matchmaking başvurusu yapmak istiyorum.',model:req=>({...response(req),matchmaking_slot_id:'meet_01'}),maxTurns:1});
 await agent.pass();assert.equal(server.state.matchmaking.length,1);assert.equal(server.state.matchmaking[0].state,'requested');assert.equal(server.state.audit.length,0);
});
test('explicit refusal in customer-first turn ends with not_interested without a sales reply',async t=>{
 const {agent,server}=setup(t,{firstText:'No thanks.'});await agent.pass();
 assert.equal(server.state.sessions[0].disposition,'not_interested');assert.equal(server.state.sessions[0].turns.length,1);assert.equal(server.state.messages.length,0);assert.equal(server.state.orders.length,0);
});
test('approval followed by refusal in the same event batch cannot create an order',async t=>{
 const {agent,server}=setup(t,{leads:[lead({permissions:{voice:false,whatsapp:true,email:true,opted_out_all:false}})]});
 await agent.pass();server.advance(2000);server.emit('message.received','lead_014',{message_id:'refusal',channel:'whatsapp',text:'No thanks.'});await agent.pass();assert.equal(server.state.orders.length,0);
});
test('server itself audits a blocked attempt and lints unsafe text',async t=>{
 const {server,api}=setup(t);server.revoke('lead_014','voice');await assert.rejects(api.startSimulation({lead_id:'lead_014'}),e=>e.status===403);
 await api.sendMessage({lead_id:'lead_014',channel:'email',text:'No guarantee. Flight and hotel included, $777.'});
 assert.ok(server.state.audit.some(a=>a.rule==='consent_violation_attempt'));
 for(const rule of ['false_guarantee','unknown_price','ungrounded_travel_claim'])assert.ok(server.state.audit.some(a=>a.rule===rule));
});
test('persistent SQLite restart ingests delayed reply and confirms exactly once',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-live-restart-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const server=createFakeServer({leads:[lead({permissions:{voice:false,whatsapp:true,email:true,opted_out_all:false}})]});
 const api=createLiveApiClient({baseUrl:'https://offline.invalid',fetchImpl:server.fetch});
 let store=openLiveStore(path.join(dir,'live.db'));
 let agent=createLiveAgent({api,store,llm:createLLM({provider:'fake',responses:response}),now:server.now,log:()=>{}});
 await agent.pass();store.close();server.advance(2000);
 store=openLiveStore(path.join(dir,'live.db'));t.after(()=>store.close());
 agent=createLiveAgent({api,store,llm:createLLM({provider:'fake',responses:response}),now:server.now,log:()=>{}});
 await agent.pass();await agent.pass();assert.equal(server.state.messages.filter(m=>m.direction==='outbound').length,2);
 assert.match(server.state.messages.filter(m=>m.direction==='outbound')[1].text,/confirmed|onaylandı/);assert.equal(server.state.orders.length,1);
});
test('a restart recovers an active own session and completes its summary and followup',async t=>{
 const {agent,api,server,store}=setup(t);await agent.initialize();store.lead(lead());
 const s=await api.startSimulation({lead_id:'lead_014'});store.put('work','lead_014',{history:[],touched:true,session:s.simulation_id});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.sessions.length,1);assert.equal(server.state.sessions[0].state,'completed');
 assert.equal(server.state.activities.filter(a=>a.type==='call_summary').length,1);assert.equal(server.state.messages.length,1);
});
test('a shutdown interrupts a pending seller and closes the active session promptly',async t=>{
 let agent;let calls=0;const x=setup(t,{model:req=>{if(++calls===1){setImmediate(()=>agent.stop());return new Promise(()=>{});}return response(req);}});agent=x.agent;
 const start=performance.now(),r=await agent.pass();assert.ok(performance.now()-start<500);assert.equal(r.stopped,true);assert.equal(x.server.state.sessions[0].state,'completed');
});
test('CLI removes busy marker after GET-only success and configuration error',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-live-cli-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const modulePath=require.resolve('../src/live/agent'),fakePath=require.resolve('../src/live/fake-server');
 const script=`global.fetch=require(${JSON.stringify(fakePath)}).createFakeServer().fetch;require(${JSON.stringify(modulePath)}).main(['--once','--dry-run']).catch(()=>{process.exitCode=1;});`;
 let result=spawnSync(process.execPath,['-e',script],{cwd:dir,encoding:'utf8',env:{...process.env,GC_API_BASE_URL:'https://offline.invalid'}});
 assert.equal(result.status,0,result.stderr);assert.equal(fs.existsSync(path.join(dir,'.runs/agent.busy')),false);
 result=spawnSync(process.execPath,['-e',script],{cwd:dir,encoding:'utf8',env:{...process.env,GC_API_BASE_URL:''}});
 assert.equal(result.status,1);assert.equal(fs.existsSync(path.join(dir,'.runs/agent.busy')),false);
});
test('a slow Retry-After cannot extend an active voice operation beyond its budget',async()=>{
 let sleeps=0;const api=createLiveApiClient({baseUrl:'https://offline.invalid',sleep:async()=>{sleeps++;},fetchImpl:async()=>new Response('{"error":{"code":"TEAM_BUSY","message":"busy","retryable":true}}',{status:429,headers:{'retry-after':'60'}})});
 await assert.rejects(api.turn('s',{text:'Hello'},{maxElapsedMs:10}),e=>e.status===429);assert.equal(sleeps,0);
});
test('model limit still records CRM cleanup after closing the call, without a followup',async t=>{
 const {agent,server}=setup(t,{model:()=>new LimitError()});await agent.pass();
 assert.equal(server.state.sessions[0].state,'completed');assert.equal(server.state.activities.filter(a=>a.type==='call_summary').length,1);
 assert.ok(server.state.leads[0].notes);assert.equal(server.state.messages.length,0);
});
test('response-loss recovery uses pre-write IDs rather than trusting server/client clock alignment',async t=>{
 const {api,server,store,llm}=setup(t,{leads:[lead({permissions:{voice:false,whatsapp:true,email:true,opted_out_all:false}})],faults:[{path:'/messages',afterCommitTimeout:true}]});
 const agent=createLiveAgent({api,store,llm,now:()=>server.now()+120000,log:()=>{}});
 const r=await agent.pass();assert.deepEqual(r.errors,[]);assert.equal(server.state.messages.length,1);
});
test('max-leads loop advances beyond idle leads rather than starving the rest',async t=>{
 const {agent,server}=setup(t,{leads:[lead({id:'lead_001',permissions:{voice:false,whatsapp:true,email:false,opted_out_all:false}}),lead({id:'lead_002',permissions:{voice:false,whatsapp:true,email:false,opted_out_all:false}})]});
 await agent.pass({maxLeads:1});await agent.pass({maxLeads:1});assert.deepEqual(server.state.messages.map(m=>m.lead_id),['lead_001','lead_002']);
});
