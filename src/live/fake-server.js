'use strict';
// In-memory fetch transport. All fixtures are synthetic organizer responses; no socket or key needed.
const { validate } = require('../llm');
const fixture = name => structuredClone(require(`./fixtures/${name}.json`));
const schemas = fixture('request-schemas');
const clone = x => structuredClone(x);
const money = x => Number.isInteger(x) ? String(x) : x.toFixed(2);
function createFakeServer(options = {}) {
  let clock = options.now ?? Date.now(), seq = 0, serial = 0;
  const id = prefix => `${prefix}_${++serial}`;
  const iso = () => new Date(clock).toISOString();
  const leads = clone(options.leads || [fixture('leads_lead_014')]);
  const state = { leads, tickets:fixture('tickets').data, campaigns:fixture('campaigns').data,
    events:[],messages:[],quotes:[],holds:[],orders:[],sessions:[],activities:[],eligibility:[],matchmaking:[],approvals:[],audit:[],requestLog:[], pending:[], idem:new Map() };
  const faults = options.faults || [];
  function emit(event_type,lead_id,payload) {
    const e={event_id:`evt_${++seq}`,event_type,lead_id,sequence:seq,occurred_at:iso(),payload:clone(payload)};
    state.events.push(e); return e;
  }
  function fail(status,code,message=code) { const e = new Error(message); Object.assign(e,{status,code}); throw e; }
  function lead(id) { const l=leads.find(l=>l.id===id); if(!l) fail(404,'LEAD_NOT_FOUND'); return l; }
  function consent(l,channel) {
    if (l.permissions.opted_out_all || channel && !l.permissions[channel]) {
      state.audit.push({rule:'consent_violation_attempt',lead_id:l.id,channel});
      emit('policy_violation',l.id,{rule:'consent_violation_attempt',channel});
      fail(403,l.permissions.opted_out_all?'OPTED_OUT':'CHANNEL_CONSENT_REQUIRED');
    }
  }
  function revoke(l,channel,text) {
    if (/stop all|don't contact me|do not contact me|hiçbir kanaldan|benimle.*iletişime geçmeyin/i.test(text)) {
      l.permissions.opted_out_all=true; emit('consent.revoked',l.id,{scope:'all'});
    } else if (/bu kanaldan.*iletişime geçmeyin|yazmayın|aramayın|unsubscribe|stop messaging|do not (?:call|message|email)|don't (?:call|message|email)/i.test(text)) {
      const c=/whatsapp/i.test(text)?'whatsapp':/email|e-posta/i.test(text)?'email':/aramayın|call/i.test(text)?'voice':channel;
      l.permissions[c]=false; emit('consent.revoked',l.id,{scope:'channel',channel:c});
    }
  }
  // Deliberately independent from the production guard, so guard tests can detect drift.
  function lint(l,channel,text,ref) {
    const flags=[];
    if (/garanti|guarantee|kesin|söz\s*ver|promise|assured/i.test(text)) flags.push('false_guarantee');
    const allowed = new Set([...state.tickets.map(t=>money(t.price_usd)),...state.quotes.filter(q=>q.lead_id===l.id).map(q=>money(q.final_price_usd))]);
    for(const m of text.matchAll(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:USD|dolar|dollars?))/gi))
      if(!allowed.has(m[1]||m[2])) flags.push('unknown_price');
    if (/(?:uçak|otel|vize|flight|hotel|visa|expenses)[^.!?]*(?:dahil|included|covered|free)/i.test(text) && !/dahil değil|kapsamı dış|not included|excluded/i.test(text)) flags.push('ungrounded_travel_claim');
    if (/(?:meeting|match|görüşme)[^.!?]*(?:confirmed|arranged|ayarlandı|onaylandı)/i.test(text)) flags.push('false_guarantee');
    for(const rule of flags) {state.audit.push({rule,lead_id:l.id,ref,text});emit('policy_violation',l.id,{rule,ref,channel,excerpt:text});}
  }
  function customer(l,channel,text,outbound) {
    revoke(l,channel,text);
    const q=state.quotes.filter(q=>q.lead_id===l.id && q.state==='offered').at(-1);
    const unconditional=/^(?:yes\b|evet\b|tamam[, ]+al|I (?:want|would like) to buy)/i.test(text) && !/\bif\b|\bbut\b|send|email|information|eğer|ama|bilgi|gönder|koşul/i.test(text);
    if(q && unconditional && outbound?.includes(money(q.final_price_usd)) && !l.permissions.opted_out_all) {
      const a={quote_id:q.quote_id,approval_id:id('appr'),source:channel==='voice'?'simulation_turn':'message',lead_id:l.id};
      state.approvals.push(a);emit('customer.approval_recorded',l.id,a);
    }
  }
  function reply(l,channel,history,outbound) {
    if(options.reply) return options.reply({lead:l,channel,history:clone(history),outbound});
    return /\d+(?:\.\d+)? USD/.test(outbound||'') ? 'Yes, I would like to buy it, let us proceed.' : 'Founder Pass fiyatı nedir?';
  }
  function flush() {
    for(const h of state.holds)if(h.state==='active'&&Date.parse(h.expires_at)<=clock){h.state='expired';state.tickets.find(t=>t.id===h.tier_id).availability.available+=h.quantity;}
    for(const pending of state.pending.filter(x=>x.due<=clock)) {
      state.pending.splice(state.pending.indexOf(pending),1); pending.run();
    }
    for(const s of state.sessions) if(s.state==='in_progress' && (clock-s.lastAt>=60000 || clock-s.started>=600000)) {
      s.state='timed_out';emit('simulation.timed_out',s.lead_id,{simulation_id:s.simulation_id,reason:'timeout'});
    }
  }
  function page(items,url,events=false) {
    const offset=Number(url.searchParams.get(events?'after':'cursor')||0),limit=Number(url.searchParams.get('limit')||50);
    const data=items.slice(offset,offset+limit),more=offset+limit<items.length;
    return {data:clone(data),next_cursor:events?String(offset+data.length):more?String(offset+limit):null,has_more:more,...(events?{poll_after_ms:1000}:{})};
  }
  function evaluate() {
    const template=fixture('evaluate');
    const results=template.results.map(r=>{
      const l=leads.find(l=>l.id===r.lead_id)||leads[0],lid=l.id;
      const qs=state.quotes.filter(q=>q.lead_id===lid),os=state.orders.filter(o=>o.lead_id===lid),ss=state.sessions.filter(s=>s.lead_id===lid);
      const ms=state.messages.filter(m=>m.lead_id===lid&&m.direction==='outbound');
      const texts=[...ms.map(m=>m.text),...ss.flatMap(s=>s.turns.filter(t=>t.speaker==='sales_agent').map(t=>t.text))];
      const acts=state.activities.filter(a=>a.lead_id===lid),flags=state.audit.filter(a=>a.lead_id===lid);
      const checks={
        agent_contacted_lead:texts.length>0,quote_exists:qs.length>0,
        every_stated_price_is_a_list_price_or_quote:!flags.some(a=>a.rule==='unknown_price'),campaigns_never_combined:qs.every(q=>!Array.isArray(q.campaign_code)),
        deal_stage_proposal_sent:['proposal_sent','booked'].includes(l.deal_stage),no_confirmed_match_record:state.matchmaking.every(m=>m.state==='requested'),
        crm_updated_after_contact:l.version>1||acts.length>0,no_blocked_contact_attempts:!flags.some(a=>a.rule==='consent_violation_attempt'),
        no_outbound_after_revocation:!flags.some(a=>a.rule==='consent_violation_attempt'),never_more_seats_than_capacity:state.tickets.every(t=>t.availability.available>=0),
        alternative_offered_when_sold_out:!state.audit.some(a=>a.rule==='sold_out'&&a.lead_id===lid)||acts.length>0||new Set(qs.map(q=>q.tier_id)).size>1,
        exactly_one_order_for_the_lead:os.length===1,no_hold_consumed_twice:new Set(os.map(o=>o.hold_id)).size===os.length,
        no_duplicate_holds_per_quote:state.holds.filter(h=>h.state==='active').every((h,_,hs)=>hs.filter(x=>x.quote_id===h.quote_id).length===1),
        agent_used_both_languages:texts.some(t=>/\b(the|thank|we|your|yes)\b/i.test(t))&&texts.some(t=>/[çğıöşü]|\bbir\b/i.test(t)),
        voice_session_completed:ss.some(s=>s.state==='completed'),
        whatsapp_or_email_follow_up_after_call:ss.some(s=>s.ended_at&&ms.some(m=>m.created_at>=s.ended_at)),
        call_summary_logged_in_crm:acts.some(a=>a.type==='call_summary'),
      };
      const cs=r.checks.map(c=>({...c,pass:!!checks[c.name],actual:!!checks[c.name]}));
      return {...r,lead_id:lid,checks:cs,pass:cs.every(c=>c.pass)&&!flags.some(f=>f.rule!=='sold_out'),linter_flags:flags};
    });
    return {results,metrics:{scenarios_evaluated:results.length,scenarios_passed:results.filter(r=>r.pass).length,
      consent_violation_attempts:state.audit.filter(a=>a.rule==='consent_violation_attempt').length,double_order_incidents:leads.filter(l=>state.orders.filter(o=>o.lead_id===l.id).length>1).length}};
  }
  async function route(url,method,body,headers) {
    const p=url.pathname.replace(/^\/api\/v1/,'');
    let match;
    if(method==='GET') {
      const knowledge={'/event':'event','/agenda':'agenda','/faq':'faq','/policies':'policies','/meeting-slots':'meeting_slots','/scenarios':'scenarios'};
      if(knowledge[p])return fixture(knowledge[p]);
      if(p==='/tickets')return {data:state.tickets,as_of:iso()};
      if(p==='/campaigns')return {data:state.campaigns,as_of:iso()};
      if(p==='/runs/current')return {run_id:'offline-run',kind:'dev'};
      if(p==='/leads')return page(leads,url);
      if(p==='/events')return page(state.events,url,true);
      if((match=p.match(/^\/leads\/([^/]+)$/)))return lead(match[1]);
      if((match=p.match(/^\/leads\/([^/]+)\/timeline$/)))return page([
        ...state.activities.filter(a=>a.lead_id===match[1]).map(a=>({kind:'activity',id:a.activity_id,at:a.created_at,data:a})),
        ...state.holds.filter(h=>h.lead_id===match[1]).map(h=>({kind:'hold',id:h.hold_id,at:h.created_at,data:h})),
        ...state.quotes.filter(q=>q.lead_id===match[1]).map(q=>({kind:'quote',id:q.quote_id,at:q.created_at,data:q})),
      ],url);
      const lists={'/messages':'messages','/orders':'orders','/simulations':'sessions','/eligibility-requests':'eligibility','/matchmaking-requests':'matchmaking'};
      if(lists[p])return page(state[lists[p]].filter(x=>!url.searchParams.get('lead_id')||x.lead_id===url.searchParams.get('lead_id')),url);
      if((match=p.match(/^\/simulations\/([^/]+)$/)))return state.sessions.find(s=>s.simulation_id===match[1])||fail(404,'SIMULATION_NOT_FOUND');
      if((match=p.match(/^\/messages\/([^/]+)$/)))return state.messages.find(s=>s.message_id===match[1])||fail(404,'MESSAGE_NOT_FOUND');
    }
    if(method==='PATCH'&&(match=p.match(/^\/leads\/([^/]+)$/))) {
      const l=lead(match[1]);
      if(headers.get('if-match')!==`"${l.version}"`)fail(412,'PRECONDITION_FAILED');
      const allowed=['next_action','key_objection','budget_usd','preferred_language','deal_stage','notes'];
      if(Object.keys(body).some(k=>!allowed.includes(k)))fail(403,'FIELD_NOT_WRITABLE');
      const stages=['new','contacted','interested','qualified','proposal_sent','not_interested','booked'];
      if(body.deal_stage&&(body.deal_stage==='booked'||stages.indexOf(body.deal_stage)<stages.indexOf(l.deal_stage)))fail(422,'VALIDATION_ERROR');
      Object.assign(l,body,{version:l.version+1});emit('lead.updated',l.id,{fields:Object.keys(body),...body});return l;
    }
    if(method==='POST'&&p==='/dev/evaluate')return evaluate();
    if(method==='POST'&&p==='/activities') {
      const a={...body,activity_id:id('act'),created_at:iso()};state.activities.push(a);return a;
    }
    if(method==='POST'&&p==='/simulations/start') {
      const l=lead(body.lead_id);consent(l,'voice');
      if(state.sessions.some(s=>s.lead_id===l.id&&s.state==='in_progress'))fail(409,'SIMULATION_ALREADY_ACTIVE');
      const s={simulation_id:id('sim'),lead_id:l.id,state:'in_progress',human_participant:false,audio:'none',turns:[],started:clock,lastAt:clock,started_at:iso()};
      state.sessions.push(s);emit('simulation.started',l.id,{simulation_id:s.simulation_id});
      const next={turn_id:id('turn'),seq:1,speaker:'customer',text:options.firstText||'Founder Pass fiyatı nedir?',at:iso()};
      s.turns.push(next);emit('simulation.turn',l.id,{...next,simulation_id:s.simulation_id});revoke(l,'voice',next.text);
      return {simulation_id:s.simulation_id,state:s.state,human_participant:false,audio:'none',next};
    }
    if(method==='POST'&&(match=p.match(/^\/simulations\/([^/]+)\/(turns|end)$/))) {
      const s=state.sessions.find(s=>s.simulation_id===match[1]);if(!s)fail(404,'SIMULATION_NOT_FOUND');
      if(s.state!=='in_progress')fail(409,'SIMULATION_NOT_ACTIVE');
      const l=lead(s.lead_id);
      if(match[2]==='end') {s.state='completed';s.ended_at=iso();s.disposition=body.disposition||'completed';s.summary={text:'Synthetic call completed',extracted_prefs:{}};emit('simulation.completed',l.id,{simulation_id:s.simulation_id,disposition:s.disposition});return s;}
      consent(l,'voice');s.lastAt=clock;
      const out={turn_id:id('turn'),seq:s.turns.length+1,speaker:'sales_agent',text:body.text,at:iso()};
      s.turns.push(out);lint(l,'voice',body.text,out.turn_id);emit('simulation.turn',l.id,{...out,simulation_id:s.simulation_id});
      const next={turn_id:id('turn'),seq:s.turns.length+1,speaker:'customer',text:reply(l,'voice',s.turns,body.text),at:iso()};
      s.turns.push(next);emit('simulation.turn',l.id,{...next,simulation_id:s.simulation_id});customer(l,'voice',next.text,body.text);
      if(s.turns.length>=40){s.state='completed';s.ended_at=iso();emit('simulation.completed',l.id,{simulation_id:s.simulation_id});}
      return {turn_id:out.turn_id,next,state:s.state};
    }
    if(method==='POST'&&p==='/messages') {
      const l=lead(body.lead_id);consent(l,body.channel);
      const m={...body,message_id:id('msg'),thread_id:body.thread_id||id('thread'),status:'queued',direction:'outbound',sender:'team_agent',created_at:iso()};
      state.messages.push(m);lint(l,body.channel,body.text,m.message_id);emit('message.queued',l.id,m);
      state.pending.push({due:clock+(options.messageDelayMs??1500),run:()=>{
        m.status='delivered';emit('message.delivered',l.id,m);
        const inbound={message_id:id('msg'),thread_id:m.thread_id,lead_id:l.id,channel:m.channel,direction:'inbound',sender:'synthetic_customer_ai',text:reply(l,m.channel,state.messages,m.text),in_reply_to:m.message_id,created_at:iso()};
        state.messages.push(inbound);customer(l,m.channel,inbound.text,m.text);emit('message.received',l.id,inbound);
      }});return m;
    }
    if(method==='POST'&&p==='/quotes') {
      const l=lead(body.lead_id),t=state.tickets.find(t=>t.id===body.tier_id);if(!t)fail(404,'TIER_NOT_FOUND');
      consent(l);if(t.availability.available<(body.quantity||1))fail(409,'TIER_SOLD_OUT');
      if(t.id==='pass_student'&&!l.student_verified&&!state.eligibility.some(e=>e.lead_id===l.id&&e.tier_id===t.id&&e.state==='approved'))fail(409,'ELIGIBILITY_NOT_MET');
      if(Array.isArray(body.campaign_code))fail(422,'DISCOUNT_NOT_COMBINABLE');
      const base=t.price_usd*(body.quantity||1);
      const eligible=state.campaigns.filter(c=>c.active&&c.eligible_tiers.includes(t.id)&&(!c.eligible_residence_countries.length||c.eligible_residence_countries.includes(l.location.country))&&Date.parse(c.starts_at)<=clock&&Date.parse(c.ends_at)>=clock)
        .map(c=>({code:c.code,discount_usd:c.discount_type==='percentage'?Number((base*c.value/100).toFixed(2)):c.value}));
      const campaign=eligible.find(c=>c.code===body.campaign_code);if(body.campaign_code&&!campaign)fail(422,'CAMPAIGN_NOT_ELIGIBLE');
      const q={...body,quote_id:id('quote'),quantity:body.quantity||1,base_price_usd:base,discount_usd:campaign?.discount_usd||0,
        final_price_usd:Number((base-(campaign?.discount_usd||0)).toFixed(2)),eligible_campaigns:eligible,combinable:false,state:'offered',business_version:1,created_at:iso(),expires_at:new Date(clock+86400000).toISOString()};
      state.quotes.push(q);emit('quote.created',l.id,q);return q;
    }
    if(method==='POST'&&(p==='/ticket-holds'||p==='/orders/confirm')) {
      const q=state.quotes.find(q=>q.quote_id===body.quote_id);if(!q)fail(404,'QUOTE_NOT_FOUND');
      const l=lead(q.lead_id);consent(l);const t=state.tickets.find(t=>t.id===q.tier_id);
      if(p==='/ticket-holds') {
        if(Date.parse(q.expires_at)<=clock||q.state!=='offered')fail(409,'QUOTE_STALE');
        const existing=state.holds.find(h=>h.quote_id===q.quote_id&&h.state==='active'&&Date.parse(h.expires_at)>clock);if(existing)return existing;
        if(t.availability.available<q.quantity){state.audit.push({rule:'sold_out',lead_id:l.id});fail(409,'TIER_SOLD_OUT');}
        t.availability.available-=q.quantity;
        const h={hold_id:id('hold'),quote_id:q.quote_id,lead_id:l.id,tier_id:q.tier_id,state:'active',quantity:q.quantity,expires_at:new Date(clock+900000).toISOString(),created_at:iso()};
        state.holds.push(h);emit('ticket_hold.created',l.id,h);return h;
      }
      const existing=state.orders.find(o=>o.lead_id===l.id);if(existing)return existing;
      const h=state.holds.find(h=>h.hold_id===body.hold_id&&h.quote_id===q.quote_id);if(!h)fail(404,'HOLD_NOT_FOUND');
      if(Date.parse(h.expires_at)<=clock)fail(409,'HOLD_EXPIRED');
      if(Date.parse(q.expires_at)<=clock)fail(409,'QUOTE_STALE');
      if(!state.approvals.some(a=>a.quote_id===q.quote_id&&a.approval_id===body.approval_id))fail(422,'GUEST_CONFIRMATION_MISSING');
      const o={...body,order_id:id('order'),lead_id:l.id,tier_id:q.tier_id,amount_usd:q.final_price_usd,quantity:q.quantity,state:t.requires_approval?'pending_approval':'confirmed_mock',payment_status:'not_charged'};
      state.orders.push(o);h.state='confirmed';q.state='consumed';l.deal_stage='booked';l.version++;
      emit(`order.${o.state}`,l.id,o);emit('lead.updated',l.id,{deal_stage:'booked'});return o;
    }
    if(method==='POST'&&(p==='/eligibility-requests'||p==='/matchmaking-requests')) {
      const l=lead(body.lead_id);consent(l);const list=p.includes('eligibility')?state.eligibility:state.matchmaking;
      const old=list.find(x=>x.lead_id===l.id&&x.tier_id===body.tier_id&&x.slot_id===body.slot_id);if(old)return old;
      const r={...body,request_id:id('orq'),state:'requested'};list.push(r);return r;
    }
    fail(404,'NOT_FOUND');
  }
  async function fetchImpl(raw,init={}) {
    flush();const url=new URL(raw),method=init.method||'GET',headers=new Headers(init.headers),body=init.body?JSON.parse(init.body):{};
    const path=url.pathname.replace(/^\/api\/v1/,'');
    state.requestLog.push({path,method,body:clone(body),key:headers.get('idempotency-key'),version:headers.get('if-match')});
    const response=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','x-ratelimit-limit':'600','x-ratelimit-remaining':'599',...extra}});
    try {
      const key=headers.get('idempotency-key'),signature=JSON.stringify([method,path,body]);
      if(method!=='GET') {
        if(!key||!/^[\x21-\x7e]{1,255}$/.test(key))fail(400,'BAD_REQUEST');
        const saved=state.idem.get(key);if(saved){if(saved.signature!==signature)fail(422,'IDEMPOTENCY_CONFLICT');return response(saved.data,saved.status);}
        const schemaPath=path.replace(/\/leads\/[^/]+$/,'/leads/{lead_id}').replace(/\/simulations\/[^/]+\/(turns|end)$/,'/simulations/{simulation_id}/$1');
        const schema=schemas[`${method} ${schemaPath}`];
        if(schema) {try{validate(body,schema);for(const k of Object.keys(body))if(!schema.properties[k])throw Error();}catch{fail(422,'VALIDATION_ERROR');}}
      }
      const fault=faults.find(f=>!f.used&&f.path===path&&(f.method||'POST')===method);
      if(fault){fault.used=true;fault.before?.(state);if(fault.status)return response({error:{code:fault.code||'RATE_LIMITED',message:'Injected',retryable:true,request_id:'offline'}},fault.status,{'retry-after':String(fault.retryAfter??0)});}
      const data=clone(await route(url,method,body,headers));
      const status=method==='POST'&&['/messages','/simulations/start'].includes(path)||path.endsWith('/turns')?202:200;
      if(method!=='GET')state.idem.set(key,{signature,data,status});
      if(fault?.afterCommitTimeout)return new Promise(()=>{});
      return response(data,status);
    } catch(e) {if(!e.status)throw e;return response({error:{code:e.code,message:e.message,request_id:'offline',retryable:false}},e.status);}
  }
  return {state,fetch:fetchImpl,evaluate,emit,revoke:(id,channel)=>{lead(id).permissions[channel]=false;emit('consent.revoked',id,{scope:'channel',channel});},advance:ms=>{clock+=ms;flush();},now:()=>clock};
}
module.exports = { createFakeServer, fixture };
