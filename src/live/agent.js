'use strict';
const { createLiveApiClient } = require('../api');
const { createLLM } = require('../llm');
const { openLiveStore, keyFor, applyTextConsent } = require('./store');
const { loadKnowledge } = require('./knowledge');
const { liveSellerTurn, selectCampaign } = require('../seller/live');
const { guardedDraft, guard, language, safeSentence, budgetKnown, renderPrices, amount } = require('./guard');
const {closingOnly,writingRequest,purchaseQuestion,goalQuestion,withoutPurchaseQuestions,readySignal,personalNames}=require('./conversation');
const {sentences}=require('./guard');
const fs = require('node:fs');
const path = require('node:path');
class StopPass extends Error { constructor(message) { super(message);this.name='StopPass';this.local=true; } }
class StopLead extends Error { constructor(message) { super(message);this.name='StopLead';this.local=true; } }
class SkipWrite extends StopLead { constructor(message) { super(message);this.code='IDEMPOTENCY_CONFLICT'; } }
const activeOrder = order => ['confirmed_mock','pending_approval'].includes(order?.state);
const stages=['new','contacted','interested','qualified','proposal_sent','not_interested','booked'];
function createLiveAgent({api,store,llm,now=Date.now,maxTurns=8,callBudgetMs=480000,turnBudgetMs=45000,log=console.log}={}) {
  let facts,runId,polling,stopped=false;
  const stopWaiters=new Set();
  function halt(){stopped=true;for(const wake of stopWaiters)wake();}
  const state = id=>store.get('work',id)||{history:[],touched:false};
  const save = (id,w)=>store.put('work',id,w);
  function assertRunning() { if(stopped)throw new StopPass('Pass stopped'); }
  async function initialize() {
    const run=await api.currentRun(); runId=run.run_id||run.run?.run_id;
    if(!runId)throw Error('Current run id missing');
    const previous=store.get('meta','run');
    if(previous&&previous!==runId)throw Error('Database belongs to another run; use a new --db');
    store.put('meta','run',runId);facts=await loadKnowledge(api,store,runId);
  }
  async function poll() {
    if(polling)return polling;
    polling=(async()=>{
      let page;
      do {
        const cursor=store.get('meta','cursor');
        page=await api.events({after:cursor,limit:200});
        for(const e of page.data) {
          if(!store.event(e))continue;
          if(e.event_type==='message.received')inbound(e.lead_id,e.payload.text,e.payload.channel,e.payload.message_id);
          if(e.event_type==='policy_violation') {
            const p=e.payload||{};
            if((['critical','major'].includes(p.severity)||!p.severity&&['false_guarantee','unknown_price','ungrounded_travel_claim','consent_violation_attempt'].includes(p.rule)) && (store.get('own',p.ref)||store.all('attempt').some(a=>a.lead_id===e.lead_id&&a.text&&p.excerpt&&a.text.includes(p.excerpt)))) {
              halt();store.log('stop',{reason:'policy_violation',event:e});
            }
          }
        }
        if(page.has_more&&(!page.next_cursor||page.next_cursor===cursor))throw Error('Nonadvancing event cursor');
        if(page.next_cursor)store.put('meta','cursor',page.next_cursor);
        store.put('meta','poll_after_ms',page.poll_after_ms||1000);
      }while(page.has_more);
      assertRunning();return page;
    })();
    try{return await polling;}finally{polling=null;}
  }
  async function refresh(id) { const l=store.lead(await api.getLead(id));return l; }
  function allowed(id,channel) {
    const l=store.get('lead',id);
    return l&&!l.permissions.opted_out_all&&!store.get('revoked',id)?.all&&(!channel||store.permitted(id,channel));
  }
  async function permit(id,channel,cleanup=false) {
    if(!cleanup)await poll();await refresh(id);if(!cleanup)assertRunning();
    if(!allowed(id,channel))throw new StopLead(`Locally suppressed ${channel||'write'} for ${id}`);
  }
  async function timeline(id) {
    const items=[];let cursor;
    do {const p=await api.timeline(id,{limit:200,cursor});items.push(...p.data);cursor=p.has_more?p.next_cursor:null;}while(cursor);
    return items;
  }
  async function resolveWrite(a) {
    const b=a.body;
    if(a.kind==='confirm')return (await api.all('orders',{lead_id:a.lead_id})).find(o=>activeOrder(o)&&(o.quote_id===b.quote_id||o.lead_id===a.lead_id));
    if(a.kind==='message')return (await api.all('messages',{lead_id:a.lead_id})).find(m=>m.direction==='outbound'&&m.channel===b.channel&&m.text===b.text&&(a.baseline?!a.baseline.includes(m.message_id):m.created_at>=a.started_at));
    if(['start','turn','end'].includes(a.kind)) {
      let s;
      if(a.kind==='start')s=(await api.all('simulations',{lead_id:a.lead_id})).find(s=>a.baseline?!a.baseline.includes(s.simulation_id):s.started_at>=a.started_at);
      else s=await api.getSimulation(a.target);
      if(!s)return null;
      if(a.kind==='end')return s.state==='completed'?s:null;
      if(a.kind==='start') {const full=await api.getSimulation(s.simulation_id);return {...full,next:full.turns?.find(t=>t.speaker==='customer')};}
      const out=s.turns?.find(t=>t.speaker==='sales_agent'&&t.text===b.text&&t.seq>a.afterSeq);
      return out?{turn_id:out.turn_id,next:s.turns.find(t=>t.seq>out.seq&&t.speaker==='customer'),state:s.state}:null;
    }
    if(a.kind==='patch') {const l=await api.getLead(a.lead_id);return Object.entries(b).every(([k,v])=>JSON.stringify(l[k])===JSON.stringify(v))?l:null;}
    if(a.kind==='eligibility'||a.kind==='matchmaking') {
      const p=await api.request(a.kind,'GET',{lead_id:a.lead_id});return p.data.find(x=>a.kind==='eligibility'?x.tier_id===b.tier_id:x.slot_id===b.slot_id);
    }
    const items=await timeline(a.lead_id);
    const kind=a.kind==='hold'?'hold':a.kind==='quote'?'quote':'activity';
    return items.filter(x=>x.kind===kind).map(x=>({...x.data,_timeline_id:x.id,created_at:x.data.created_at||x.at})).find(x=>
      a.kind==='hold'?x.quote_id===b.quote_id:(a.baseline?!a.baseline.includes(x._timeline_id):x.created_at>=a.started_at)&&Object.entries(b).every(([k,v])=>k==='lead_id'||JSON.stringify(x[k])===JSON.stringify(v)));
  }
  async function reconcile(a) {
    try{return await resolveWrite(a);}
    catch(e){throw new StopPass(`Unresolved ${a.kind} for ${a.lead_id}: reconciliation failed (${e.code||e.message})`);}
  }
  // Persist the original payload before dispatch; recovery never creates a new key.
  async function write(kind,id,identity,body,send,extra={}) {
    const key=keyFor(runId,id,kind,identity,body,extra.target??null,extra.version??null);
    // Retain legacy stored requests with identical bodies across the A5 → A6 upgrade.
    const legacy=store.get('write',keyFor(runId,id,kind,identity));
    const prior=store.get('write',key)||(legacy&&JSON.stringify(legacy.body)===JSON.stringify(body)?legacy:null);
    if(prior?.status==='accepted')return prior.response;
    if(prior?.error==='IDEMPOTENCY_CONFLICT')throw new SkipWrite(`Previously skipped conflicting ${kind} for ${id}`);
    if(prior&&JSON.stringify(prior.body)!==JSON.stringify(body))throw new StopLead('Stored write payload differs; refusing a new action');
    let baseline;
    if(!prior) {
      if(kind==='message')baseline=(await api.all('messages',{lead_id:id})).map(m=>m.message_id);
      if(kind==='start')baseline=(await api.all('simulations',{lead_id:id})).map(s=>s.simulation_id);
      if(kind==='quote'||kind==='activity')baseline=(await timeline(id)).map(x=>x.id);
    }
    const a=prior||{key,kind,identity,lead_id:id,body:structuredClone(body),started_at:new Date(now()).toISOString(),baseline,...extra};
    if(prior&&['pending','uncertain'].includes(prior.status)) {
      const found=await reconcile(a);
      if(found) {store.put('write',a.key,{...a,status:'accepted',response:found});return found;}
      throw new StopPass(`Uncertain ${kind} for ${id}: no authoritative result yet; original key retained`);
    }
    if(!extra.cleanup)assertRunning();
    if(['message','turn'].includes(kind)&&state(id).quiet)throw new StopLead('Conversation is quiet');
    if(kind!=='end'&&(!allowed(id,extra.channel)||!extra.cleanup&&(state(id).refused||store.get('refused',id))))throw new StopLead(`Locally suppressed ${kind} for ${id}`);
    store.put('write',a.key,{...a,status:'pending'});
    if(body.text)store.put('attempt',key,{lead_id:id,text:body.text,started_at:a.started_at});
    const opts={idempotencyKey:a.key,beforeAttempt:extra.channel?()=>permit(id,extra.channel):undefined,beforeDispatch:()=>{if(!extra.cleanup)assertRunning();if(['message','turn'].includes(kind)&&state(id).quiet)throw new StopLead('Conversation is quiet');if(kind!=='end'&&(!allowed(id,extra.channel)||!extra.cleanup&&(state(id).refused||store.get('refused',id))))throw new StopLead('Consent changed before dispatch');}};
    try {
      const response=await send(opts);store.put('write',a.key,{...a,status:'accepted',response});
      if(response?.turn_id||response?.message_id)store.put('own',response.turn_id||response.message_id,true);
      return response;
    } catch(e) {
      store.put('write',a.key,{...a,status:e.uncertain?'uncertain':'failed',error:e.code||e.message});
      if(e.status===403&&extra.channel)store.revoke(id,extra.channel);
      if(e.status===429||e.status===503)halt();
      if(e.code==='IDEMPOTENCY_IN_PROGRESS')throw new StopPass(`Unresolved in-progress ${kind} for ${id}`);
      if(e.status===422&&e.code==='IDEMPOTENCY_CONFLICT'){store.log('write_conflict',{lead_id:id,kind,key:a.key,reason:e.message});throw new SkipWrite(`Skipped conflicting ${kind} for ${id}`);}
      if(e.uncertain) {const found=await reconcile(a);if(found){store.put('write',a.key,{...a,status:'accepted',response:found});return found;}throw new StopPass(`Unresolved uncertain ${kind} for ${id}`);}
      throw e;
    }
  }
  async function activity(id,type,summary,identity,cleanup=false) {
    await permit(id,undefined,cleanup);const body={lead_id:id,type,summary:summary.slice(0,4000)};
    try{return await write('activity',id,identity,body,o=>api.activity(body,o),{cleanup});}
    catch(e){if(e instanceof SkipWrite)return null;throw e;}
  }
  function context(id) {
    const l=store.get('lead',id),w=state(id),patch=w.card||{};
    return {role:patch.role||l.details?.role||l.segment,goal:patch.primary_goal||l.details?.primary_goal||'',budget:patch.budget_usd??l.budget_usd,objection:patch.key_objection||l.key_objection};
  }
  function nextAction(id) {
    const order=store.get('order',id);
    return activeOrder(order)?order.state==='pending_approval'?'Await organizer review; answer questions only':'Answer service questions only':
      state(id).refused||store.get('refused',id)?'No further sales contact':'Reply on permitted inbound channel';
  }
  function readableSummary(id,disposition) {
    const c=context(id),w=state(id),order=store.get('order',id),q=w.quote,en=w.crmContext||{};
    const english=(value,fallback)=>{
      const text=String(value||'').replace(/[_\n]+/g,' ').trim();
      if(!text)return 'Not stated';
      // Common organizer labels remain useful before the first model translation arrives.
      if(/[çğıöşüİ]/u.test(text))return fallback;
      return text.slice(0,80);
    };
    const role=english(en.role||c.role,'Role recorded');
    const goal=english(en.goal||c.goal,'Goal recorded; English detail unavailable');
    const objection=english(en.objections||c.objection,'Concern recorded; English detail unavailable');
    const offered=q?`${q.tier_id}, ${q.campaign_code||'no code'}, ${amount(q.final_price_usd)} USD`:'None';
    return `Role: ${role}. Goal: ${goal}. Budget: ${Number.isFinite(c.budget)?c.budget+' USD':'Not stated'}. Objections: ${objection}. Offered: ${offered}. Outcome: ${order?.state||disposition||(w.refused?'Declined':'In discussion')}. Next: ${nextAction(id)}.`.slice(0,600);
  }
  async function crm(id,identity,cleanup=false) {
    const l=await refresh(id);if(!allowed(id))return;
    const c=context(id),w=state(id);
    const body={next_action:nextAction(id),key_objection:c.objection||null,notes:readableSummary(id)};
    if(Number.isFinite(c.budget))body.budget_usd=c.budget;
    const target=w.refused?'not_interested':w.quote?'proposal_sent':'contacted';
    if(l.deal_stage!=='booked'&&stages.indexOf(target)>=stages.indexOf(l.deal_stage))body.deal_stage=target;
    for(let i=0;i<2;i++) {
      const current=i?await refresh(id):l;
      if(current.deal_stage==='booked'||body.deal_stage&&stages.indexOf(current.deal_stage)>stages.indexOf(body.deal_stage))delete body.deal_stage;
      try {
        await write('patch',id,[identity,current.version],body,o=>api.patchLead(id,body,{...o,version:current.version}),{cleanup,version:current.version});
        const after=await refresh(id);
        if(!Object.entries(body).every(([k,v])=>JSON.stringify(after[k])===JSON.stringify(v)))throw new StopLead('CRM read-back mismatch');
        return after;
      } catch(e) {if(e instanceof SkipWrite)return refresh(id);if(e.status!==412||i)throw e;}
    }
  }
  async function quote(id,tier,renew=false) {
    await permit(id);const l=store.get('lead',id),w=state(id);
    const ticket=facts.tickets.find(t=>t.id===tier);if(!ticket)throw Error('Unknown tier');
    if(ticket.requires_approval) {
      const body={lead_id:id,tier_id:tier};
      await write('eligibility',id,tier,body,o=>api.eligibility(body,o));
    }
    const round=renew?(w.quoteRound||0)+1:w.quoteRound||0;
    w.quoteRound=round;save(id,w);
    try {
      const base={lead_id:id,tier_id:tier,quantity:1};
      let q=await write('quote',id,[tier,round,'base'],base,o=>api.quote(base,o));
      store.put('quote',q.quote_id,q);
      const code=selectCampaign(q,l,facts.campaigns,now());
      if(code){const body={...base,campaign_code:code};q=await write('quote',id,[tier,round,code],body,o=>api.quote(body,o));store.put('quote',q.quote_id,q);}
      const latest=state(id);latest.quote=q;save(id,latest);await crm(id,['quote',q.quote_id]);return q;
    } catch(e) {
      if(e.code==='ELIGIBILITY_NOT_MET') {await activity(id,'follow_up_task','Tier eligibility is subject to organizer review; student proof or investor profile required.',['eligibility',tier,round]);return null;}
      if(e.code==='TIER_SOLD_OUT') {await soldOut(id,tier);return state(id).quote||null;}
      throw e;
    }
  }
  async function soldOut(id,tier) {
    facts.tickets=(await api.tickets()).data;store.put('knowledge',runId,facts);
    await activity(id,'follow_up_task',`${tier} is sold out. Review another eligible tier with the customer.`,['sold-out',tier,state(id).quote?.quote_id]);
    const w=state(id);w.quote=null;w.soldOut=tier;save(id,w);
    // A recorded task satisfies the inventory fallback without silently changing the customer's purchase.
  }
  async function purchase(id) {
    const w=state(id),q=w.quote;if(!q||store.get('ordered',id)||store.get('refused',id)||w.refused)return null;
    await permit(id);
    const existing=await api.all('orders',{lead_id:id});
    const ordered=existing.find(activeOrder);
    if(ordered){store.put('ordered',id,true);store.put('order',id,ordered);return ordered;}
    const approval=store.get('approval',q.quote_id);
    if(!approval||approval.lead_id!==id||!w.offered?.includes(q.quote_id))return null;
    try {
      const body={quote_id:q.quote_id};
      const hold=await write('hold',id,q.quote_id,body,o=>api.hold(body,o));
      const confirm={quote_id:q.quote_id,hold_id:hold.hold_id,approval_id:approval.approval_id};
      const order=await write('confirm',id,q.quote_id,confirm,o=>api.confirmOrder(confirm,o));
      store.put('ordered',id,true);store.put('order',id,order);return order;
    } catch(e) {
      if(e.code==='TIER_SOLD_OUT'){await soldOut(id,q.tier_id);return null;}
      if(['HOLD_EXPIRED','QUOTE_STALE'].includes(e.code)&&!w.requoted) {
        w.requoted=true;save(id,w);const fresh=await quote(id,q.tier_id,true);
        if(fresh) {
          const latest=state(id);latest.priceChanged=fresh.final_price_usd!==q.final_price_usd;save(id,latest);
          // Approval ids are bound to quote ids. Never transfer an old approval to a fresh quote.
          await activity(id,'follow_up_task',latest.priceChanged?'Updated quote price: ask the customer again.':'Price unchanged; wait for server approval bound to the refreshed quote before confirmation.',['requote',fresh.quote_id]);
        }
        return null;
      }
      throw e;
    }
  }
  function customerLanguage(id) {
    const l=store.get('lead',id);return language(state(id).history.filter(h=>h.role==='user').at(-1)?.content,l.preferred_language);
  }
  function knownBudget(id) {return budgetKnown({lead:store.get('lead',id),card:context(id),history:state(id).history});}
  function bilingualFollowup(id,mode) {
    const locales=store.get('lead',id).also_speaks||[];
    return mode==='followup'&&!state(id).followupSent&&locales.some(l=>/^tr(?:-|$)/i.test(l))&&locales.some(l=>/^en(?:-|$)/i.test(l));
  }
  function priceSources(id) {
    const order=store.get('order',id),quotes=store.all('quote');
    return activeOrder(order)?[...quotes.filter(q=>q.quote_id!==order.quote_id),{quote_id:order.quote_id,lead_id:id,final_price_usd:order.amount_usd}]:quotes;
  }
  function orderText(id,lang,bilingual=false,question) {
    const o=store.get('order',id),ticket=facts.tickets.find(t=>t.id===o.tier_id)?.name||o.tier_id;
    const price=`[[PRICE:${o.quote_id}]]`,pending=o.state==='pending_approval';
    let en=`Your ${ticket} order is ${pending?'under organizer review':'confirmed'}; the recorded amount is ${price}. Travel, accommodation and visa are not included.`;
    let tr=`${ticket} bilet siparişiniz ${pending?'organizatör incelemesinde':'onaylandı'}; kayıtlı tutar ${price}. Seyahat, konaklama ve vize dahil değil.`;
    if(question&&/price|cost|amount|fiyat|tutar|ne kadar/iu.test(question)){en=`Your ${ticket} order amount is ${price}.`;tr=`${ticket} bilet siparişinizin tutarı ${price}.`;}
    else if(question&&/travel|flight|hotel|visa|accommodation|seyahat|uçak|otel|vize|konaklama/iu.test(question)){en='Travel, accommodation and visa are not included in your ticket.';tr='Seyahat, konaklama ve vize biletinize dahil değil.';}
    const primary=lang==='en'?en:tr,secondary=lang==='en'?tr:en;
    return renderPrices(bilingual||lang==='mixed'?`${primary}\n\n${secondary}`:primary,priceSources(id),id);
  }
  function guardContext(id,lang,bilingual=false,afterOrder=false) {
    const primary=lang==='en'?'en':'tr',w=state(id);
    const fallbackText=afterOrder?orderText(id,lang,bilingual):bilingual?renderPrices(
      `${primary==='en'?'Your ticket quote':'Bilet teklifiniz'}${w.quote?' [[PRICE:'+w.quote.quote_id+']]':''}.\n\n${primary==='en'?'Bilet teklifiniz':'Your ticket quote'}${w.quote?' [[PRICE:'+w.quote.quote_id+']]':''}.`,priceSources(id),id):safeSentence(lang);
    return {personalNames:[...personalNames(store.get('lead',id)),...(w.personalNames||[])],leadId:id,quotes:priceSources(id),tickets:facts.tickets,expectedLanguage:bilingual?'mixed':lang,budgetKnown:knownBudget(id),bilingual,primaryLanguage:primary,afterOrder,fallbackText};
  }
  async function draft(id,mode,channel,valid=()=>true,allowTier=true) {
    const check=()=>{if(!valid())throw new StopLead('Call draft expired');assertRunning();};
    check();
    const l=store.get('lead',id),w=state(id);
    const ctx={goal_question_asked:!!w.goalQuestionAsked,awaiting_readiness:!!w.awaitingReadiness,asked_quotes:w.askedQuotes||[],lead:l,card:context(id),history:w.history,event_facts:facts,quote:activeOrder(store.get('order',id))?priceSources(id).find(q=>q.quote_id===store.get('order',id).quote_id):w.quote||null,order:store.get('order',id),mode,channel,price_changed:w.priceChanged??null,budget_known:knownBudget(id),bilingual_followup:bilingualFollowup(id,mode)};
    let turn=await liveSellerTurn(ctx,llm);check();
    const lang=language(w.history.filter(x=>x.role==='user').at(-1)?.content,l.preferred_language);
    const guardCtx=guardContext(id,lang,ctx.bilingual_followup,mode==='service');
    guardCtx.budgetKnown ||= budgetKnown({card:turn.card_patch});
    let text=await guardedDraft(withoutPurchaseQuestions(turn.reply_text),async reason=>{turn=await liveSellerTurn(ctx,llm,reason);check();return withoutPurchaseQuestions(turn.reply_text);},
      guardCtx,lang,detail=>store.log('guard_block',{lead_id:id,...detail}));
    check();
    const latest=state(id);latest.card={...latest.card,...Object.fromEntries(Object.entries(turn.card_patch||{}).filter(([,v])=>v!=null))};
    latest.language=lang;
    if(turn.crm_context_en)latest.crmContext=turn.crm_context_en;
    // Refusal is based on inbound evidence, not the model's classification alone.
    save(id,latest);
    // Stops are decided from inbound evidence immediately, never solely by a model field.
    if(allowTier&&!ctx.order&&turn.tier_id&&turn.tier_id!==latest.quote?.tier_id&&turn.tier_evidence&&w.history.filter(x=>x.role==='user').at(-1)?.content.includes(turn.tier_evidence)&&new RegExp(({pass_founder:'founder|kurucu',pass_student:'student|öğrenci',pass_investor:'investor|yatırımcı',pass_community:'community|topluluk'})[turn.tier_id],'i').test(turn.tier_evidence)) {
      await quote(id,turn.tier_id);
      return draft(id,mode,channel,valid,false); // one rewrite to the newly issued quote
    }
    if(!ctx.order&&turn.matchmaking_slot_id&&facts.meetingSlots.some(s=>s.id===turn.matchmaking_slot_id&&s.available>0)&&
      /(?:apply|application|başvur)/i.test(w.history.filter(x=>x.role==='user').at(-1)?.content||'')) {
      const body={lead_id:id,slot_id:turn.matchmaking_slot_id};await permit(id);check();
      await write('matchmaking',id,body.slot_id,body,o=>api.matchmaking(body,o));
    }
    const finalLang=guardCtx.repairedLanguage||lang;
    const current=state(id),q=current.quote,goal=current.card?.primary_goal||context(id).goal;
    const appendQuestion=(tr,en)=>{
      if(ctx.bilingual_followup&&!guardCtx.repairedLanguage || finalLang==='mixed') {
        const parts=text.split(/\n\s*\n/);
        if(parts.length===2)text=parts.map((p,n)=>`${p} ${n===0?(lang==='en'?en:tr):(lang==='en'?tr:en)}`).join('\n\n');
        else text+=` ${tr} ${en}`;
      } else text+=` ${finalLang==='en'?en:tr}`;
    };
    if(!ctx.order&&mode!=='service'&&!goal&&!current.goalQuestionAsked) {
      // Discovery takes priority over closing; exactly one short goal question.
      text=text.split(/\n\s*\n/).map(p=>sentences(p).filter(s=>!s.includes('?')).join(' ').trim()).join('\n\n');
      appendQuestion('Etkinlikteki öncelikli hedefiniz nedir?','What is your main goal for the event?');
    } else if(!ctx.order&&mode!=='service'&&q&&!current.refused&&!store.get('refused',id)&&!current.awaitingReadiness&&!(current.askedQuotes||[]).includes(q.quote_id)&&ctx.price_changed!==false) {
      const e=turn.sales_evidence,customerWords=[ctx.card.objection,...ctx.history.filter(h=>h.role==='user').map(h=>h.content)].filter(Boolean);
      let answered='';try{answered=e?.answer_evidence?renderPrices(e.answer_evidence,priceSources(id),id):'';}catch{}
      if(e?.objection_evidence&&customerWords.some(t=>t.includes(e.objection_evidence))&&answered.length>=20&&text.includes(answered)&&text.includes(`${amount(q.final_price_usd)} USD`)) {
        const price=`${amount(q.final_price_usd)} USD`;
        appendQuestion(`Bileti ${price} tutarında ayırmamı ister misiniz?`,`Would you like me to reserve the ticket at ${price}?`);
      }
    }
    return {text,lang,singleLanguage:guardCtx.repairedLanguage};
  }
  function inbound(id,text,channel,ref) {
    applyTextConsent(store,id,channel,text);
    const w=state(id);
    if(store.get('refused',id))w.refused=true;
    if(!w.history.some(h=>h.ref===ref)) {
      w.history.push({role:'user',content:text,channel,ref});
      w.quiet=closingOnly(text);
      if(!w.quiet&&(w.askedQuotes||[]).length)w.awaitingReadiness=!readySignal(text);
      if(channel==='voice')w.writingChannel=writingRequest(text);
    }
    save(id,w);
  }
  function outbound(id,text,ref) {
    const w=state(id);w.history.push({role:'assistant',content:text,ref});
    if(w.quote&&text.includes(require('./guard').amount(w.quote.final_price_usd)+' USD'))w.offered=[...new Set([...(w.offered||[]),w.quote.quote_id])];
    if(w.quote&&sentences(text).some(purchaseQuestion))w.askedQuotes=[...new Set([...(w.askedQuotes||[]),w.quote.quote_id])];
    if(sentences(text).some(goalQuestion))w.goalQuestionAsked=true;
    w.touched=true;save(id,w);
    if(ref)store.put('own',ref,true);
  }
  async function message(id,mode,identity,incoming,textOverride) {
    await refresh(id);
    if(state(id).quiet)return;
    const requested=state(id).writingChannel;
    const channel=incoming?.channel||(requested&&requested!=='written'&&store.permitted(id,requested)?requested:['whatsapp','email'].find(c=>store.permitted(id,c)));
    if(!channel||!allowed(id,channel)){
      const w=state(id);if(mode==='followup')w.followupUnavailable=true;
      if(activeOrder(store.get('order',id)))w.confirmationUnavailable=true;save(id,w);return;
    }
    const order=store.get('order',id),confirmation=activeOrder(order)&&mode!=='service';
    if(confirmation&&state(id).confirmationSent)return;
    if(confirmation)identity=['confirmation',order.order_id];
    const logical=keyFor(runId,id,'message',identity);
    const priorKey=store.get('operation',logical);
    const prior=priorKey?store.get('write',priorKey):store.get('write',logical);
    const lang=customerLanguage(id),bilingual=bilingualFollowup(id,mode);
    const serviceFact=mode==='service'&&/price|cost|amount|fiyat|tutar|ne kadar|travel|flight|hotel|visa|accommodation|seyahat|uçak|otel|vize|konaklama/iu.test(incoming?.text||'');
    const d=prior?{text:prior.body.text,singleLanguage:prior.repairedLanguage}:textOverride?{text:textOverride}:confirmation||serviceFact?{text:orderText(id,lang,bilingual,serviceFact?incoming.text:null)}:await draft(id,mode,channel);
    await permit(id,channel);
    const checked=guard(d.text,guardContext(id,d.singleLanguage||lang,d.singleLanguage?false:bilingual,activeOrder(order)));
    if(!checked.ok){store.log('guard_block',{lead_id:id,reason:checked.reason,phase:'dispatch'});throw new StopLead(`Final outbound guard blocked text: ${checked.reason}`);}
    const body=prior?prior.body:{lead_id:id,channel,text:d.text,...(channel==='email'?{subject:'Global Connect'}:{}),
      ...(incoming?.thread_id?{thread_id:incoming.thread_id}:{}),...(incoming?.message_id?{in_reply_to:incoming.message_id}:{})};
    store.put('operation',logical,prior?.key||keyFor(runId,id,'message',identity,body,null,null));
    const m=await write('message',id,identity,body,o=>api.sendMessage(body,o),{channel,repairedLanguage:d.singleLanguage});
    outbound(id,d.text,m.message_id);if(incoming)store.put('handled',incoming.message_id,true);
    const w=state(id);if(confirmation)w.confirmationSent=m.message_id;if(mode==='followup')w.followupSent=true;save(id,w);
    await crm(id,['message',m.message_id]);
    await poll();return m;
  }
  function extractPrefs(id,s) {
    const prefs=s.summary?.extracted_prefs||s.extracted_prefs||{},w=state(id);
    w.personalNames=[...new Set([...(w.personalNames||[]),...personalNames(s.summary),...personalNames(prefs)])];
    if(Number.isFinite(prefs.budget_usd))w.card={...w.card,budget_usd:prefs.budget_usd};
    if(prefs.objections?.length){
      const objection=prefs.objections.join('; ').slice(0,500);
      if(objection!==w.card?.key_objection)w.crmContext={...w.crmContext,objections:null};
      w.card={...w.card,key_objection:objection};
    }
    save(id,w);
  }
  async function finishCall(id,session,disposition='follow_up_requested') {
    // Read first: A5 ended sessions without journaling. Never resubmit an already ended session.
    let s=await api.getSimulation(session);
    if(s.state==='in_progress') {
      const prior=store.all('write').find(w=>w.kind==='end'&&w.target===session);
      const body=prior?.body||{disposition};
      try {s=await write('end',id,session,body,o=>api.endSimulation(session,body,{...o,timeoutMs:5000}),{cleanup:true,target:session});}
      catch(e) {if(e.code==='SIMULATION_NOT_ACTIVE'||e instanceof SkipWrite){s=await api.getSimulation(session);if(s.state==='in_progress'&&e instanceof SkipWrite)throw e;}else throw e;}
    }
    if(s.state==='in_progress')throw new StopPass('Session end uncertain; reconcile before further work');
    const w=state(id);w.session=null;w.callEnded=session;w.refused=w.refused||!!store.get('refused',id);save(id,w);
    extractPrefs(id,s);
    if(!allowed(id))return;
    if(!w.summarySent&&store.get('write',keyFor(runId,id,'activity',['summary',session]))?.status!=='accepted'){await activity(id,'call_summary',readableSummary(id,s.disposition||disposition),['summary',session],true);const latest=state(id);latest.summarySent=true;save(id,latest);}
    await crm(id,['call',session],true);
    if(!w.quiet&&!w.refused&&!w.suppressed&&!stopped&&!w.followupSent)await message(id,'followup',['followup',session]);
  }
  async function closePurchasedCall(id,session,s) {
    if(state(id).closingSent||state(id).quiet||s.state!=='in_progress'||!allowed(id,'voice'))return;
    const lang=customerLanguage(id);
    const text=lang==='en'?'Thank you for your time; goodbye.':lang==='mixed'?'Teşekkürler, görüşürüz; thank you and goodbye.':'Zaman ayırdığınız için teşekkürler, görüşürüz.';
    await permit(id,'voice');const body={text};
    const r=await write('turn',id,[session,'order-closing'],body,o=>api.turn(session,body,{...o,timeoutMs:2000,maxElapsedMs:2000}),{channel:'voice',target:session,afterSeq:s.next?.seq||0});
    outbound(id,text,r.turn_id);if(r.next)inbound(id,r.next.text,'voice',r.next.turn_id);
    const w=state(id);w.closingSent=true;save(id,w);
  }
  async function call(id) {
    const callStarted=now();
    await permit(id,'voice');
    let w=state(id),s;
    if(w.session)return finishCall(id,w.session);
    else {
      const body={lead_id:id};s=await write('start',id,'first',body,o=>api.startSimulation(body,o),{channel:'voice'});
      w=state(id);w.session=s.simulation_id;w.touched=true;save(id,w);
    }
    const session=s.simulation_id,deadline=callStarted+Math.min(callBudgetMs,480000);
    extractPrefs(id,s);
    if(s.next)inbound(id,s.next.text,'voice',s.next.turn_id);
    let disposition='follow_up_requested',failure;
    try {
      for(let i=0;i<Math.min(maxTurns,18)&&s.state==='in_progress';i++) {
        await poll();await refresh(id);
        if(!allowed(id,'voice'))break;
        if(state(id).refused||store.get('refused',id)){disposition='not_interested';break;}
        if(state(id).quiet){disposition='completed';break;}
        if(state(id).writingChannel)break;
        if(await purchase(id)){disposition='completed';await closePurchasedCall(id,session,s);break;}
        let timer,expired=false;
        const turnDeadline=Math.min(deadline,now()+Math.min(turnBudgetMs,45000));
        const remaining=turnDeadline-now();if(remaining<=0)break;
        let wake;
        const interrupted=new Promise(resolve=>{wake=()=>{expired=true;resolve(null);};stopWaiters.add(wake);});
        const d=await Promise.race([draft(id,'call','voice',()=>!expired&&now()<turnDeadline).catch(e=>{if(e instanceof StopLead&&e.message==='Call draft expired')return null;throw e;}),interrupted,new Promise(resolve=>{timer=setTimeout(()=>{expired=true;resolve(null);},remaining);})]).finally(()=>{clearTimeout(timer);stopWaiters.delete(wake);});
        if(!d||now()>=turnDeadline){
          if(allowed(id,'voice')&&!stopped&&now()<deadline) {
            const lang=state(id).language||language(state(id).history.filter(h=>h.role==='user').at(-1)?.content,store.get('lead',id).preferred_language);
            const text=lang==='en'?'Thank you for your time. We can continue on a permitted message channel.':lang==='mixed'?'Teşekkürler, görüşürüz. Thank you for your time.':lang==='ru'?'Спасибо за ваше время. До свидания.':'Zaman ayırdığınız için teşekkürler. Görüşürüz.';
            // The end request follows immediately even if this final turn times out.
            try {await permit(id,'voice');const body={text};const r=await write('turn',id,[session,'goodbye'],body,o=>api.turn(session,body,{...o,timeoutMs:2000,maxElapsedMs:2000}),{channel:'voice',target:session,afterSeq:s.next?.seq||0});outbound(id,text,r.turn_id);if(r.next)inbound(id,r.next.text,'voice',r.next.turn_id);}catch(e){store.log('call_goodbye',{lead_id:id,error:e.message});if(e instanceof StopPass||e.status===429||e.status===503)throw e;}
          }
          break;
        }
        await permit(id,'voice');
        if(now()>=turnDeadline)break;
        const checked=guard(d.text,guardContext(id,d.lang));
        if(!checked.ok)throw new StopLead(`Final outbound guard blocked text: ${checked.reason}`);
        const body={text:d.text};
        const r=await write('turn',id,[session,i],body,o=>api.turn(session,body,{...o,timeoutMs:Math.max(1,Math.min(10000,deadline-now())),maxElapsedMs:Math.max(1,deadline-now())}),
          {channel:'voice',target:session,afterSeq:s.next?.seq||0});
        outbound(id,d.text,r.turn_id);
        if(r.next)inbound(id,r.next.text,'voice',r.next.turn_id);
        s={...s,...r};extractPrefs(id,r);
        await poll();
        if(state(id).refused){disposition='not_interested';break;}
        if(state(id).quiet){disposition='completed';break;}
        if(state(id).writingChannel)break;
        if(await purchase(id)){disposition='completed';await closePurchasedCall(id,session,s);break;}
      }
    } catch(e) {failure=e;if(e instanceof StopPass)halt();if(e instanceof StopLead){const w=state(id);w.suppressed=true;save(id,w);}if(e.code==='LLM_LIMIT'||e.name==='LimitError')halt();}
    finally {
      try {await finishCall(id,session,disposition);}catch(e){if(!failure||e instanceof StopPass||e.status===429||e.status===503)failure=e;}
    }
    if(failure)throw failure;
  }
  async function processLead(id) {
    await refresh(id);let l=store.get('lead',id),w=state(id);
    if(!allowed(id))return;
    // GET orders, not a CRM stage or stale local flag, determines the purchase stop.
    const order=(await api.all('orders',{lead_id:id})).find(activeOrder);
    store.put('ordered',id,!!order);store.put('order',id,order||null);
    if(w.suppressed){delete w.suppressed;save(id,w);}
    // Resolve every pending stored operation before new work, including cleanup.
    for(const a of store.all('write').filter(a=>a.lead_id===id&&['pending','uncertain'].includes(a.status))) {
      const found=await reconcile(a);if(!found)throw new StopPass(`Unresolved ${a.kind} for ${id}`);
      store.put('write',a.key,{...a,status:'accepted',response:found});
      if(a.kind==='confirm'){store.put('ordered',id,true);store.put('order',id,found);}
      if(a.kind==='start'){w.session=found.simulation_id;w.touched=true;save(id,w);}
      if(a.kind==='message'){outbound(id,a.body.text,found.message_id);w=state(id);}
    }
    if(w.quiet){
      for(const m of store.all('inbound').filter(m=>m.lead_id===id&&!store.get('handled',m.message_id)))store.put('handled',m.message_id,true);
      if(w.session)return finishCall(id,w.session,'completed');
      return;
    }
    if(w.session)return finishCall(id,w.session,order?'completed':undefined);
    if(w.callEnded&&!w.quiet&&!w.followupSent&&!w.followupUnavailable&&!w.refused)return finishCall(id,w.callEnded);
    if(l.deal_stage==='not_interested'||w.refused||store.get('refused',id))return;
    if(!['voice','whatsapp','email'].some(c=>store.permitted(id,c)))return;
    const pending=store.all('inbound').filter(m=>m.lead_id===id&&!store.get('handled',m.message_id)).sort((a,b)=>(a.sequence||0)-(b.sequence||0));
    if(activeOrder(store.get('order',id))) {
      if(!w.confirmationSent&&store.all('write').some(a=>a.lead_id===id&&a.kind==='confirm'&&a.status==='accepted'))await message(id,'confirmation',['confirmation',store.get('order',id).order_id]);
      const latest=state(id);latest.touched=true;save(id,latest);
      for(const m of pending) {
        inbound(id,m.text,m.channel,m.message_id);
        if(closingOnly(m.text)||state(id).quiet){store.put('handled',m.message_id,true);continue;}
        if(allowed(id,m.channel)&&!store.get('refused',id)&&/[?]|\b(?:what|how|when|where)\b|nedir|ne kadar/iu.test(m.text))await message(id,'service',m.message_id,m);
        store.put('handled',m.message_id,true);
      }
      return;
    }
    if(!w.quote&&!w.soldOut)await quote(id,l.interested_tier||'pass_community');
    if(!w.touched&&store.permitted(id,'voice'))return call(id);
    if(!w.touched)return message(id,'first','first');
    for(const m of pending) {
      inbound(id,m.text,m.channel,m.message_id);
      if(closingOnly(m.text)||state(id).quiet){store.put('handled',m.message_id,true);continue;}
      if(!allowed(id,m.channel)){store.put('handled',m.message_id,true);continue;}
      if(await purchase(id)){await message(id,'confirmation',['confirmation',store.get('order',id).order_id],m);store.put('handled',m.message_id,true);continue;}
      if(activeOrder(store.get('order',id))) {
        if(/[?]/u.test(m.text))await message(id,'service',m.message_id,m);
        store.put('handled',m.message_id,true);continue;
      }
      await message(id,'reply',m.message_id,m);
      if(state(id).refused)break;
    }
    if(!pending.length&&await purchase(id))await message(id,'confirmation',['confirmation',store.get('order',id).order_id]);
  }
  async function pass({leadId,maxLeads=Infinity,concurrency=4,dryRun=false}={}) {
    stopped=false;if(!facts)await initialize();await poll();
    const leads=leadId?[await api.getLead(leadId)]:await api.all('leads');
    leads.forEach(l=>store.lead(l));
    const pendingIds=new Set(store.all('inbound').filter(m=>!store.get('handled',m.message_id)).map(m=>m.lead_id));
    const needsWork=id=>{const w=state(id);return !w.touched||w.session||w.callEnded&&!w.quiet&&!w.followupSent&&!w.followupUnavailable||pendingIds.has(id)||!activeOrder(store.get('order',id))&&w.quote&&store.get('approval',w.quote.quote_id)||activeOrder(store.get('order',id))&&!w.confirmationSent&&!w.confirmationUnavailable&&store.all('write').some(a=>a.lead_id===id&&a.kind==='confirm'&&a.status==='accepted');};
    const candidates=leads.filter(l=>needsWork(l.id)&&allowed(l.id)&&((state(l.id).session||state(l.id).callEnded&&!state(l.id).quiet&&!state(l.id).followupSent&&!state(l.id).followupUnavailable&&!state(l.id).refused)||l.deal_stage!=='not_interested'&&['voice','whatsapp','email'].some(c=>store.permitted(l.id,c)))).slice(0,maxLeads);
    if(dryRun) {const plan=candidates.map(l=>({lead_id:l.id,action:state(l.id).touched?'answer pending inbound':store.permitted(l.id,'voice')?'voice':store.permitted(l.id,'whatsapp')?'whatsapp':'email',tier:l.interested_tier}));log(JSON.stringify({dry_run:true,plan},null,2));return {plan};}
    let index=0;const errors=[];
    await Promise.all(Array.from({length:Math.min(concurrency,candidates.length)},async()=>{
      while(!stopped&&index<candidates.length){const l=candidates[index++];try{await processLead(l.id);}catch(e){errors.push({lead_id:l.id,reason:e.message,code:e.code});store.log('error',errors.at(-1));
        if(e.code==='LLM_LIMIT'||e.name==='LimitError'||e.status===429||e.status===503||e.name==='StopPass')halt();}}
    }));
    const result={processed:index,stopped,errors,poll_after_ms:store.get('meta','poll_after_ms')};log(JSON.stringify(result));return result;
  }
  return {pass,poll,initialize,processLead,purchase,stop:halt,get stopped(){return stopped;}};
}
function parseArgs(args) {
  const out={concurrency:4,maxTurns:8,db:'.runs/live.db'};
  for(let i=0;i<args.length;i++) {
    const a=args[i];if(['--once','--loop','--dry-run'].includes(a))out[a.slice(2).replace('-','')]=true;
    else if(['--lead','--max-leads','--concurrency','--db','--max-turns'].includes(a)) {
      const v=args[++i];if(!v||v.startsWith('--'))throw Error(`Missing value for ${a}`);
      const k={'--lead':'leadId','--max-leads':'maxLeads','--concurrency':'concurrency','--db':'db','--max-turns':'maxTurns'}[a];
      out[k]=['concurrency','maxLeads','maxTurns'].includes(k)?Number(v):v;
      if(typeof out[k]==='number'&&(!Number.isInteger(out[k])||out[k]<1))throw Error(`Invalid ${a}`);
    }else throw Error(`Unknown argument ${a}`);
  }
  if(out.once&&out.loop)throw Error('Choose --once or --loop');return out;
}
async function main(args=process.argv.slice(2)) {
  if(fs.existsSync('.env'))process.loadEnvFile('.env');
  const opts=parseArgs(args),busy=path.resolve('.runs/agent.busy');fs.mkdirSync(path.dirname(busy),{recursive:true});
  const fd=fs.openSync(busy,'wx');fs.writeSync(fd,String(process.pid));fs.closeSync(fd);
  let store,agent,shutdown=false,wake;
  const cleanup=()=>{try{fs.unlinkSync(busy);}catch{}};
  const signal=()=>{shutdown=true;agent?.stop();wake?.();};
  process.on('SIGINT',signal);process.on('SIGTERM',signal);process.once('exit',cleanup);
  try {
    store=openLiveStore(opts.db);
    const api=createLiveApiClient({dryRun:opts.dryrun});
    agent=createLiveAgent({api,store,llm:opts.dryrun?null:createLLM(),maxTurns:opts.maxTurns});
    do {
      const result=await agent.pass({...opts,dryRun:opts.dryrun});
      if(result.errors?.length)process.exitCode=1;
      if(!opts.loop||shutdown||result.stopped)break;
      await new Promise(resolve=>{const timer=setTimeout(resolve,Math.min(60000,result.poll_after_ms||1000));wake=()=>{clearTimeout(timer);resolve();};});
    }while(!shutdown);
  }finally {store?.close();cleanup();process.removeListener('SIGINT',signal);process.removeListener('SIGTERM',signal);process.removeListener('exit',cleanup);}
}
if(require.main===module)main().catch(e=>{console.error(`${e.name}: ${e.message}`);process.exitCode=1;});
module.exports={createLiveAgent,parseArgs,main,StopPass};
