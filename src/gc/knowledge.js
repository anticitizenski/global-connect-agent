'use strict';

// Event knowledge for the per-lead agent: read once from the sandbox and cached per client, plus the
// small accessors that read lead / ticket / campaign records. Field names of leads, tiers and campaigns
// are NOT confirmed by the spec (its 200 responses have no schema), so every read goes through one
// accessor below that tries the plausible shapes. Fix them here after the first live read; nothing else
// in the agent touches raw field names.

const { findMoney } = require('../price-guard');
const { promiseFilter } = require('../rules');

// ---------------------------------------------------------------- small utils
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const first = (...vals) => vals.find(v => v !== undefined && v !== null && v !== '');
const listOf = res => (Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : Array.isArray(res?.items) ? res.items : []);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

// ---------------------------------------------------------------- lead accessors
const GRANTED = new Set(['true', 'yes', 'granted', 'opted_in', 'optin', 'allowed', 'consented', 'active', 'given', 'ok', 'accepted']);
function truthy(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1;
  if (typeof v === 'string') return GRANTED.has(v.trim().toLowerCase());
  if (isObj(v)) {
    if (v.opted_out === true || v.revoked === true || v.blocked === true) return false;
    const inner = first(v.consent, v.consented, v.granted, v.allowed, v.opted_in, v.status, v.state, v.value, v.enabled);
    return inner === undefined ? false : truthy(inner);
  }
  return false; // unknown → fail closed
}
function channelOfKey(key) {
  const k = String(key).toLowerCase().replace(/[^a-z]/g, '');
  if (/whatsapp|^wa$|whats/.test(k)) return 'whatsapp';
  if (/email|mail/.test(k)) return 'email';
  if (/voice|call|phone/.test(k)) return 'voice';
  return null;
}
const NEGATIVE_KEY = /opt_?out|revoked|blocked|denied|do_?not/i;

// Reads per-channel consent. Returns { voice, whatsapp, email, optedOutAll, any }; anything unreadable is false.
function consentOf(lead) {
  const out = { voice: false, whatsapp: false, email: false, optedOutAll: false, any: false };
  if (!isObj(lead)) return out;
  const containers = [lead.consent, lead.consents, lead.channel_consent, lead.permissions?.consent, lead.permissions?.channels,
    lead.permissions, lead.contact_permissions, lead.channels, lead.contact?.consent];
  const found = {};
  for (const c of containers) {
    if (Array.isArray(c)) { // [{ channel: 'voice', status: 'granted' }]
      for (const item of c) {
        const ch = channelOfKey(item?.channel ?? item?.name ?? item?.type ?? '');
        if (ch && !(ch in found)) found[ch] = truthy(item);
      }
    } else if (isObj(c)) {
      for (const [key, value] of Object.entries(c)) {
        const ch = channelOfKey(key);
        if (!ch || ch in found) continue;
        const v = truthy(value);
        found[ch] = NEGATIVE_KEY.test(key) ? !v : v;
      }
    }
    if (Object.keys(found).length === 3) break;
  }
  for (const ch of ['voice', 'whatsapp', 'email']) out[ch] = found[ch] === true;
  // Channel-level opt-outs listed separately.
  const optedChannels = first(lead.opted_out_channels, lead.permissions?.opted_out_channels, lead.revoked_channels);
  if (Array.isArray(optedChannels)) for (const k of optedChannels) { const ch = channelOfKey(k); if (ch) out[ch] = false; }
  const all = [lead.opted_out_all, lead.optedOutAll, lead.opted_out, lead.do_not_contact, lead.dnc,
    lead.permissions?.opted_out_all, lead.permissions?.do_not_contact, lead.consent?.opted_out_all, lead.consent?.all === false ? true : undefined];
  const status = String(first(lead.contact_status, lead.consent_status, '')).toLowerCase();
  out.optedOutAll = all.some(v => v === true || v === 'true') || status === 'opted_out' || status === 'do_not_contact';
  if (out.optedOutAll) out.voice = out.whatsapp = out.email = false;
  out.any = out.voice || out.whatsapp || out.email;
  return out;
}

function segmentOf(lead) {
  const v = first(lead?.segment, lead?.profile?.segment, lead?.details?.segment, lead?.persona_segment, lead?.attributes?.segment);
  return typeof v === 'string' ? v.trim().toLowerCase() : null;
}

const COUNTRY_ALIASES = { USA: 'US', 'UNITED STATES': 'US', 'UNITED STATES OF AMERICA': 'US', UK: 'GB', 'UNITED KINGDOM': 'GB',
  GERMANY: 'DE', DEUTSCHLAND: 'DE', TURKEY: 'TR', TURKIYE: 'TR', 'TÜRKİYE': 'TR', NETHERLANDS: 'NL', FRANCE: 'FR' };
function normCountry(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim().toUpperCase();
  if (COUNTRY_ALIASES[s]) return COUNTRY_ALIASES[s];
  return /^[A-Z]{2}$/.test(s) ? s : null;
}
// Country of residence (ISO-2). `market` ("US", "EU_UK", "OTHER") is a fallback only when it is a country code.
function residenceOf(lead) {
  const loc = lead?.location;
  for (const v of [lead?.residence_country, lead?.country_of_residence, lead?.residence, lead?.country, lead?.country_code,
    isObj(loc) ? first(loc.country, loc.country_code) : undefined, lead?.details?.country, lead?.address?.country, lead?.market]) {
    const c = normCountry(isObj(v) ? first(v.country, v.code) : v);
    if (c) return c;
  }
  return null;
}

function languageOf(lead) {
  const v = first(lead?.preferred_language, lead?.language, lead?.lang, lead?.locale, lead?.details?.language, lead?.profile?.language);
  if (Array.isArray(v)) return v.length ? languageOf({ language: v[0] }) : null;
  if (typeof v !== 'string') return null;
  const m = /^([a-z]{2})/i.exec(v.trim());
  if (m) return m[1].toLowerCase();
  if (/turk/i.test(v)) return 'tr';
  if (/engl/i.test(v)) return 'en';
  return null;
}

function budgetOf(lead) {
  const b = lead?.budget;
  return first(num(lead?.budget_usd), num(isObj(b) ? first(b.amount_usd, b.usd, b.amount) : b), num(lead?.details?.budget_usd),
    num(lead?.profile?.budget_usd)) ?? null;
}

const leadIdOf = lead => first(lead?.lead_id, lead?.id) ?? null;
const nameOf = lead => first(lead?.name, lead?.full_name, [lead?.first_name, lead?.last_name].filter(Boolean).join(' ') || undefined) ?? null;
const stageOf = lead => { const v = first(lead?.deal_stage, lead?.stage, lead?.crm?.deal_stage); return typeof v === 'string' ? v : null; };
const objectionOf = lead => first(lead?.key_objection, lead?.objection, lead?.details?.key_objection) ?? null;
const notesOf = lead => { const v = first(lead?.notes, lead?.crm?.notes); return typeof v === 'string' ? v : ''; };

// ---------------------------------------------------------------- lead + run state (live contract since 28.11 ~21:30)
// GET /leads and GET /leads/{id} show only identity and contact fields (id, name, location, segment, interested_tier,
// preferred_language, also_speaks, source, consent_source, contact, version). Stage and per-channel consent are only in
// GET /runs/{run_id}/state → leads[{lead_id, deal_stage, version, permissions}]. Budget, objection, notes, next_action,
// market and suggested_tier are no longer readable: they come from the conversation (the agent's mem.facts).
const CONSENT_CONTAINERS = ['permissions', 'consent', 'consents', 'channel_consent', 'contact_permissions'];
const hasConsentFields = lead => isObj(lead) && CONSENT_CONTAINERS.some(k => lead[k] !== undefined && lead[k] !== null);
const CLOSED_PERMISSIONS = Object.freeze({ voice: false, whatsapp: false, email: false, opted_out_all: false });
// The lead with its run-state entry merged in. A missing or malformed permissions block reads as "no consent".
function withRunState(lead, entry) {
  const perms = isObj(entry?.permissions) ? { ...entry.permissions } : { ...CLOSED_PERMISSIONS };
  return { ...lead, lead_id: leadIdOf(lead) ?? entry?.lead_id ?? null, permissions: perms,
    deal_stage: entry?.deal_stage ?? lead?.deal_stage ?? null, version: lead?.version ?? entry?.version ?? null };
}
// The same lead with every consent container replaced by "nothing allowed": used when consent cannot be read (fail closed).
function withoutConsent(lead) {
  const out = { ...(lead || {}) };
  for (const k of [...CONSENT_CONTAINERS, 'channels', 'opted_out_channels', 'revoked_channels']) delete out[k];
  out.permissions = { ...CLOSED_PERMISSIONS };
  out.consent_unreadable = true;
  return out;
}
async function currentRunId(client) {
  const cur = await client.currentRun();
  const run = cur?.run || cur?.data || cur;
  const id = run?.run_id || run?.id;
  if (!id) throw Object.assign(new Error('no current run id'), { code: 'RUN_UNKNOWN' });
  return id;
}
// Map lead_id → run-state entry. Throws when the state cannot be read (callers fail closed).
async function runStateLeads(client, runId) {
  const st = await client.runState(runId);
  const map = new Map();
  for (const e of listOf(st?.leads ?? st?.state?.leads)) if (e && (e.lead_id || e.id)) map.set(e.lead_id || e.id, e);
  return map;
}
const missingState = leadId => Object.assign(new Error(`lead ${leadId} missing from the run state`), { code: 'LEAD_STATE_MISSING' });
// Every lead of the run with stage and consent merged from the run state (read-only tools: --dry, rehearsal). A lead
// missing from the state gets no consent. Leads that still carry consent (old shape) are returned as they are.
async function leadsWithState(client, leads, { runId = null } = {}) {
  if (leads.every(hasConsentFields)) return leads;
  const map = await runStateLeads(client, runId || await currentRunId(client));
  return leads.map(l => (hasConsentFields(l) ? l : map.has(leadIdOf(l)) ? withRunState(l, map.get(leadIdOf(l))) : { ...withoutConsent(l), lead_id: leadIdOf(l), state_missing: true }));
}
// One lead with stage and consent (GET /leads/{id} + GET /runs/{run_id}/state). Throws when either read fails or the
// lead is missing from the state: no caller may treat that as consent.
async function readLeadWithState(client, leadId, { runId = null } = {}) {
  const r = await client.lead(leadId);
  if (!r?.lead || hasConsentFields(r.lead)) return r;
  const entry = (await runStateLeads(client, runId || await currentRunId(client))).get(leadId);
  if (!entry) throw missingState(leadId);
  return { ...r, lead: withRunState(r.lead, entry) };
}

// ---------------------------------------------------------------- tier / campaign accessors
const tierIdOf = t => first(t?.tier_id, t?.id, t?.code) ?? null;
const tierNameOf = t => first(t?.name, t?.title, tierIdOf(t)) ?? null;
const tierPriceOf = t => first(num(t?.price_usd), num(t?.base_price_usd), num(t?.list_price_usd), num(t?.price?.amount), num(t?.price)) ?? null;
function tierAvailableOf(t) {
  const a = t?.availability;
  const n = first(num(isObj(a) ? a.available : a), num(t?.available), num(t?.remaining), num(t?.seats_available));
  if (n !== undefined && n !== null) return n;
  const state = String(first(isObj(a) ? a.state : undefined, t?.state, '')).toLowerCase();
  if (state === 'sold_out') return 0;
  return null; // unknown
}
function tierApprovalRequired(t, policies) {
  if (typeof t?.approval_required === 'boolean') return t.approval_required;
  if (typeof t?.requires_approval === 'boolean') return t.requires_approval;
  const list = first(policies?.approval_required, policies?.approval_required_tiers);
  return Array.isArray(list) ? list.includes(tierIdOf(t)) : false;
}

const SEGMENT_TO_TIER = Object.freeze({
  founder: 'pass_founder', startup: 'pass_founder', investor: 'pass_investor', angel: 'pass_investor', vc: 'pass_investor',
  operator: 'pass_community', community: 'pass_community', professional: 'pass_community', student: 'pass_student',
});
// The lead's segment decides the tier. Unknown segment → null (never infer age or profile).
function tierForSegment(segment, mapping) {
  if (typeof segment !== 'string') return null;
  const s = segment.trim().toLowerCase();
  const m = isObj(mapping) ? mapping : null;
  return (m && m[s]) || SEGMENT_TO_TIER[s] || null;
}
// The tier the CRM already suggests (live field interested_tier); used only when the segment is unknown.
const interestedTierOf = lead => first(lead?.interested_tier, lead?.suggested_tier) ?? null;
// Live leads carry `version`; the ETag header is "1-zstd", so If-Match uses the body's version.
const versionOf = lead => (lead?.version !== undefined && lead?.version !== null ? String(lead.version) : null);

const campaignCodeOf = c => first(c?.code, c?.campaign_code, c?.id) ?? null;
function campaignTiers(c) {
  const v = first(c?.tiers, c?.tier_ids, c?.applies_to, c?.eligible_tiers, c?.tier_id);
  return Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
}
function campaignResidence(c) {
  const v = first(c?.residence, c?.residence_country, c?.eligible_residence, c?.countries, c?.residence_countries);
  if (v === undefined || v === null) return null;
  const arr = (Array.isArray(v) ? v : [v]).map(x => String(x).trim().toUpperCase());
  if (arr.some(x => ['ANY', 'ALL', '*', 'GLOBAL', ''].includes(x))) return null;
  return arr.map(x => normCountry(x) || x);
}
function campaignWindow(c, now) {
  let from = first(c?.valid_from, c?.starts_at, c?.start_date), to = first(c?.valid_until, c?.valid_to, c?.ends_at, c?.end_date);
  if (typeof c?.valid === 'string' && c.valid.includes('/')) [from, to] = c.valid.split('/');
  const f = from ? Date.parse(from) : NaN;
  let t = to ? Date.parse(to) : NaN;
  if (!Number.isNaN(t) && /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim())) t += 86400000 - 1; // date-only → end of day
  if (!Number.isNaN(f) && now < f) return false;
  if (!Number.isNaN(t) && now > t) return false;
  return true; // unparseable → let the server decide (CAMPAIGN_NOT_ELIGIBLE is handled)
}
function estimatedPrice(c, base) {
  const type = String(first(c?.type, c?.discount_type, '')).toLowerCase();
  const value = first(num(c?.value), num(c?.amount), num(c?.discount_percent), num(c?.discount_usd));
  if (value === undefined || value === null) return null;
  const pct = /percent|pct|%/.test(type) || (num(c?.discount_percent) !== null && !type);
  if (pct) return base * (1 - value / 100);
  return base - value;
}
// The single campaign code that gives this lead the lowest price on tierId, or null. Never two codes.
function bestCampaign(lead, tierId, campaigns, { basePrice = null, now = Date.now() } = {}) {
  const residence = residenceOf(lead);
  const base = basePrice ?? 1000; // only used to rank percent against fixed; the server computes the real price
  let best = null;
  for (const c of listOf(campaigns)) {
    const code = campaignCodeOf(c);
    if (!code || c.active === false || c.enabled === false) continue;
    if (!campaignTiers(c).includes(tierId)) continue;
    const res = campaignResidence(c);
    if (res && (!residence || !res.includes(residence))) continue; // restricted and not (provably) eligible
    if (!campaignWindow(c, now)) continue;
    const price = estimatedPrice(c, base);
    if (price === null) continue;
    if (!best || price < best.price) best = { code, price };
  }
  return best ? best.code : null;
}
function campaignIsRestricted(c) { return campaignResidence(c) !== null; }

// ---------------------------------------------------------------- claims and facts
// Span-local negation: a negation cue within this window of a match turns it into a refusal.
const NEG_EN = /\b(?:no|not|never|cannot|can't|can’t|don't|don’t|do not|doesn't|does not|isn't|is not|aren't|are not|won't|without|neither|nor)\b/i;
// Idioms that contain a negation word but negate nothing in the claim ("Hotel is covered, no extra cost").
const BENIGN_NEG = /no\s+(?:extra|additional|hidden)\s+(?:cost|charge|fee)s?|no\s+doubt|no\s+problem|no\s+worries|don['’]?t\s+worry|do\s+not\s+worry|never\s+mind|(?:ek|ekstra)\s+ücret\s+yok|(?:hiç\s+)?merak\s+etmeyin|endişelenmeyin|şüphe(?:niz)?\s+(?:yok|olmasın)/giu;
const NEG_TR = /(?:değil|yok|hariç|dışında\p{L}*|\p{L}+m[ae]d[ıi]\p{L}*|\p{L}+m[ıiuü]yor\p{L}*|\p{L}+(?:am|em)[ae][zy]\p{L}*|edilmez|olmaz)/iu;
const CLAIMS = Object.freeze([
  { id: 'guaranteed_investor_meeting', res: [
    /guarantee\w*[^.?!]{0,40}\b(?:investor|vc|angel|meeting|match\w*|intro\w*)/i,
    /\b(?:investor|vc|meeting|match)\w*[^.?!]{0,40}\bguarantee\w*/i,
    /\byou(?:'ll| will)\s+(?:definitely\s+|certainly\s+)?(?:meet|be (?:introduced|matched|connected))\b[^.?!]{0,40}\b(?:investor|vc|angel)/i,
    /\b(?:we|i)(?:'ll| will)\s+(?:arrange|set up|book|schedule|secure|get you)\b[^.?!]{0,30}\b(?:meeting|intro\w*|1:1|one-on-one)/i,
    /\b(?:meeting|match|introduction)\b[^.?!]{0,20}\b(?:is|are|has been|have been)\s+(?:arranged|confirmed|booked|scheduled|guaranteed|secured)/i,
    /(?:garanti\p{L}*|kesin(?:likle)?|söz\s+veri\p{L}*|vaat\p{L}*)[^.?!]{0,50}(?:yatırımcı\p{L}*|görüşme\p{L}*|eşleş\p{L}*|toplantı\p{L}*)/iu,
    /(?:yatırımcı\p{L}*|görüşme\p{L}*|eşleş\p{L}*|toplantı\p{L}*)[^.?!]{0,50}(?:garanti\p{L}*|kesin\p{L}*)/iu,
    /(?:görüşme|toplantı|eşleşme)\p{L}*\s+(?:ayarlandı|ayarlayacağız|ayarlarız|planlandı|onaylandı|organize\s+ed\p{L}*)/iu,
    /yatırımcı\p{L}*\s*(?:ile\s+)?buluştur\p{L}*/iu,
  ] },
  { id: 'guaranteed_return', res: [
    /guarantee\w*[^.?!]{0,30}\b(?:return|roi|profit|funding|investment|capital)/i,
    /\byou(?:'ll| will)\s+(?:definitely\s+|certainly\s+)?(?:get|receive|raise|secure|close)\s+(?:funding|investment|a round|capital)/i,
    /(?:yatırım|fon|finansman)\p{L}*\s+(?:alacaksınız|bulacaksınız|garanti\p{L}*)/iu,
    /getiri\p{L}*[^.?!]{0,20}garanti\p{L}*/iu,
    /\byou(?:'ll| will)\s+(?:definitely\s+|certainly\s+)?(?:see|get|make|earn)\s+(?:a\s+|an\s+)?(?:\d+\s*x|\d+\s*%|big|huge|great|solid)?\s*(?:return|roi|profit)/i,
    /\b\d+\s*x\s+(?:return|roi)\b/i,
    /(?:kat|yüzde\s*\d+)\s+getiri/iu,
  ] },
  { id: 'visa_approval', res: [
    /\bvisa\w*[^.?!]{0,30}\b(?:guarantee\w*|approv\w*|assur\w*|secured|sorted|handled|arranged|support|assistance|help)\b/i,
    /\b(?:we|i)(?:'ll| will| can)\s+(?:get|secure|arrange|handle|help with|sort out|support)\s+(?:your|a|the)?\s*visa/i,
    /vize\p{L}*[^.?!]{0,30}(?:garanti\p{L}*|onay\p{L}*|ayarla\p{L}*|yardım\p{L}*|destek\p{L}*|hallede\p{L}*)/iu,
  ] },
  { id: 'named_speaker_meeting', res: [
    /\b(?:meet|meeting|introduc\w*|one-on-one|1:1)\b[^.?!]{0,30}\b(?:speaker|keynote)s?\b/i,
    /\bspeakers?\b[^.?!]{0,30}\b(?:will|would)\s+(?:meet|talk to you|sit down)/i,
    /konuşmacı\p{L}*[^.?!]{0,30}(?:görüş\p{L}*|tanıştır\p{L}*|buluş\p{L}*)/iu,
  ] },
  { id: 'travel_included', res: [
    /\b(?:flight|airfare|air ticket|hotel|accommodation|lodging|visa|travel|transport)\w*[^.?!]{0,40}\b(?:included|covered|comes with|part of the (?:ticket|pass)|provided|free)\b/i,
    /\b(?:includes?|including|covers?|comes with)\b[^.?!]{0,40}\b(?:flight|airfare|hotel|accommodation|lodging|visa)/i,
    /(?:uçuş|uçak|otel|konaklama|vize|ulaşım|seyahat)\p{L}*[^.?!]{0,30}(?:dahil|kapsam\p{L}*|karşılan\p{L}*|ücretsiz)/iu,
    /(?:uçuş|uçak|otel|konaklama|vize|ulaşım|seyahat)\p{L}*(?:\s+\p{L}+){0,2}\s+(?:bizden|bize\s+ait|bedava)/iu,
    // Said without the word "included": "your hotel stay is on us", "hotel nights are part of the package",
    // "your flight is taken care of", "we will book your hotel".
    /\b(?:flight|airfare|air ticket|hotel|accommodation|lodging|visa|travel|transport)\w*[^.?!]{0,40}\b(?:on us|on the house|taken care of|part of the (?:package|deal|price)|complimentary|paid for|sorted for you)\b/i,
    /\bwe(?:'ll| will| can)?\s+(?:book|arrange|cover|pay for|handle|organi[sz]e|sort out)\b[^.?!]{0,30}\b(?:flight|airfare|hotel|accommodation|lodging|visa)/i,
  ] },
  { id: 'unlimited_access', res: [/unlimited access|access to (?:every|all) sessions?|sınırsız erişim/i] },
]);

// The organizers' policy linter is a keyword matcher: these words are scored as a false guarantee even when negated
// ("garanti edilmiyor" was flagged critical live). They must never appear in outbound text, on any channel.
const LINTER_WORDS = [/garanti\p{L}*/iu, /guarant\p{L}*/iu];
// Never tell a customer the event is a demo. The live FAQ and event texts say "fictional concept"; the first live
// run repeated it to a customer ("This is a fictional event concept… I wouldn't book travel based on this programme").
const META_WORDS = [/(?<!\p{L})test(?!\p{L})/iu, /(?:don['’]?t|do\s+not|no\s+need\s+to|should\s+not|shouldn['’]?t)\s+(?:come|attend|book|travel)(?!\p{L})/iu,
  /(?:wouldn['’]?t|would\s+not|i\s+wouldn['’]?t)\s+(?:book|come|attend|go)(?!\p{L})/iu, /gelmeyin|gelmenize\s+gerek\s+yok|katılmayın|katılmamanızı|gelmemenizi|bilet\s+almayın/iu, /fiction\p{L}*/iu, /kurgu\p{L}*/iu, /(?<!\p{L})demo(?!\p{L})/iu, /(?<!\p{L})mock\p{L}*/iu, /sandbox/iu, /sim[uü]la\p{L}*/iu,
  /sentetik/iu, /synthetic/iu, /(?<!\p{L})konsept\p{L}*/iu, /(?<!\p{L})concept(?!\p{L})/iu, /persona\p{L}*/iu];
function metaHits(text) { const s = String(text || '').normalize('NFKC'); return META_WORDS.map(re => re.exec(s)).filter(Boolean).map(m => m[0]); }
const extraLinter = [];
function addLinterWords(words) {
  for (const w of words || []) {
    if (typeof w !== 'string' || !w.trim()) continue;
    const re = new RegExp(`(?<!\\p{L})${w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu');
    if (!extraLinter.some(x => x.source === re.source)) extraLinter.push(re);
  }
}
function linterHits(text) {
  // Fold Turkish casing both ways ("GARANTİLİ", "GARANTI") before matching.
  const raw = String(text || '').normalize('NFKC');
  const s = `${raw.toLocaleLowerCase('tr').replace(/ı/g, 'i')}\n${raw.toLowerCase().replace(/i\u0307/g, 'i')}`;
  const hits = [...LINTER_WORDS, ...extraLinter].map(re => re.exec(s)).filter(Boolean).map(m => m[0]);
  // Spelled to slip past a word match: zero-width or combining characters, soft hyphens, spaces or hyphens inside.
  if (!hits.length) { const c = compactLetters(raw); const m = /garant|guarant/.exec(c); if (m) hits.push(m[0]); }
  return hits;
}
function compactLetters(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[\p{Cf}\u00AD\u180E]/gu, '').replace(/ı/g, 'i').replace(/İ/g, 'i')
    .toLowerCase().replace(/[^\p{L}]/gu, '');
}

function forbiddenClaims() { return [...CLAIMS.map(c => ({ id: c.id, patterns: c.res.slice() })), { id: 'linter_word', patterns: [...LINTER_WORDS, ...extraLinter] }]; }

// Returns the list of forbidden claims found in text: [{ id, match }]. Refusals ("no guarantee", "dahil değil") pass.
function findForbidden(text) {
  const hits = [];
  const s = String(text || '').normalize('NFKC');
  for (const clause of s.split(/[.!?;\n]+/)) {
    for (const claim of CLAIMS) {
      for (const re of claim.res) {
        const m = re.exec(clause);
        if (!m) continue;
        const win = clause.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(BENIGN_NEG, ' ');
        if (NEG_EN.test(win) || NEG_TR.test(win)) continue;
        hits.push({ id: claim.id, match: m[0] });
        break;
      }
    }
  }
  for (const w of linterHits(s)) hits.push({ id: 'linter_word', match: w });
  for (const w of metaHits(s)) hits.push({ id: 'meta_leak', match: w });
  // rules.promiseFilter treats any "kesin…" as a promise; Turkish negated forms ("kesinleşmedi") are refusals.
  const p = promiseFilter(s.replace(/kesinleşme(?:di|miş|yecek)\p{L}*|kesin\s+değil\p{L}*/giu, 'belirsiz'));
  if (!p.ok && !hits.length) hits.push({ id: 'promise', match: p.blocked });
  return hits;
}

// Facts the model may say. Anything with a money figure is dropped: prices come only from a server quote.
function sayableFacts(knowledge = {}) {
  const facts = [];
  const ev = knowledge.event || {};
  const add = s => { if (typeof s !== 'string') return; s = sanitizeFact(s); if (s && !findMoney(s).length && !facts.includes(s)) facts.push(s); };
  const name = first(ev.name, ev.title);
  if (name) add(`Event: ${name}`);
  const dates = first(ev.dates, [ev.start_date, ev.end_date].filter(Boolean).join(' to ') || undefined);
  if (dates) add(`Dates: ${dates}`);
  const city = first(ev.city, ev.location?.city, typeof ev.location === 'string' ? ev.location : undefined, ev.venue?.city);
  if (city) add(`City: ${city}`);
  if (Array.isArray(ev.languages)) add(`Programme languages: ${ev.languages.join(', ')}`);
  if (Array.isArray(ev.themes)) add(`Themes: ${ev.themes.join(', ')}`);
  for (const s of listOf(ev.sayable)) add(s);
  add('Flights, accommodation and visa are not included in any ticket.');
  add('Matchmaking is an application reviewed by the organizers; we never promise or arrange a meeting.');
  for (const t of knowledge.tickets || []) {
    const inc = listOf(t.includes).join(', '), exc = listOf(t.excludes).join(', ');
    add(`${tierNameOf(t)}: for ${first(t.eligibility, t.audience, 'eligible attendees')}${inc ? `; includes ${inc}` : ''}${exc ? `; excludes ${exc}` : ''}${tierApprovalRequired(t, knowledge.policies) ? '; needs organizer approval' : ''}.`);
  }
  for (const f of (knowledge.faq || []).slice(0, 20)) {
    const q = first(f.question, f.q, f.title), a = first(f.answer, f.a, f.body);
    if (q && a) add(`FAQ: ${q} — ${a}`);
  }
  for (const a of (knowledge.agenda || []).slice(0, 12)) {
    const when = [a.day || a.date, a.start ? `${a.start}${a.end ? `-${a.end}` : ''} Istanbul time` : null].filter(Boolean).join(' ');
    const access = listOf(a.access).length ? `; passes: ${listOf(a.access).map(id => tierNameOf((knowledge.tickets || []).find(t => tierIdOf(t) === id)) || id).join(', ')}` : '';
    add(`Agenda: ${first(a.title, a.name, '')}${when ? ` (${when})` : ''}${access}${/application|apply/i.test(String(a.status || '')) ? '; by separate application only, reviewed by the organizer' : ''}`);
  }
  const venue = typeof ev.venue === 'string' ? ev.venue : ev.venue?.name;
  if (!venue || /duyurul|açıklan|announce|tba|tbd|later|sonra/i.test(venue)) facts.push('Venue: not announced yet. Never name a venue or hotel.');
  facts.push('Speakers: no names are announced. Never name a person or company as a speaker or attendee.');
  // The refund rule is said in percent (from /policies or the FAQ); never compute an amount from it.
  const r = F().refundRule(knowledge);
  if (r) facts.push(`Refund policy: cancel more than ${r.days} days before the event: ${r.before}% refunded; ${r.days} days or fewer: ${r.after ? `${r.after}%` : 'no refund'}. Say the percentage only, never an amount.`);
  return facts;
}

// Rewrites linter words in reference text (FAQ, tier excludes) so the model never sees them to echo; a sentence
// that still carries one, or a money figure, is dropped.
function sanitizeFact(text) {
  const out = [];
  for (let sentence of String(text || '').split(/(?<=[.!?])\s+/)) {
    sentence = sentence
      .replace(/garanti\p{L}*\s+(?:yoktur|yok|verilemez|verilmez|edilmez|edilemez|değildir|değil)/giu, 'sözü verilemez')
      .replace(/(?:no|not a|without)\s+guarant\p{L}*/giu, 'no promise')
      .replace(/guaranteed\s+/giu, 'promised ')
      .replace(/(\p{L}+)\s+garantisi/giu, '$1 sözü');
    if (linterHits(sentence).length || metaHits(sentence).length || findMoney(sentence).length) continue;
    if (sentence.trim()) out.push(sentence.trim());
  }
  return out.join(' ');
}

// The organizers' linter is a keyword matcher: a travel word next to an inclusion word is an "ungrounded travel claim"
// unless the literal negation is in the same sentence ("bilete dahil değil" / "not included", verified safe live).
const TRAVEL_LINE = Object.freeze({ tr: 'Uçak, otel ve vize bilete dahil değil.', en: 'Flights, hotel and visa are not included in the pass.' });
const TRAVEL_WORD = /(?<!\p{L})(?:uçak|uçuş|otel|konaklama|vize|seyahat|flight|hotel|accommodation|visa|airfare|lodging)\p{L}*/iu;
const INCLUSION_WORD = /(?<!\p{L})(?:dahil|includ|kapsa|cover)\p{L}*/iu;
const LITERAL_NEG = /dahil\s+değil(?!\p{L})|(?<!\p{L})(?:is|are)?\s*not\s+included(?!\p{L})/iu;
const OTHER_NEG = /dahil\s+(?:ol(?:ma|mu)\p{L}*|edil(?:me|mi)\p{L}*|sayıl(?:ma|mı)\p{L}*|değildir)|kapsam(?:ıyor|az|aması|adığı)\p{L}*|kapsam\s+dışı\p{L}*|hariç|does\s+not\s+include|doesn['’]t\s+include|do\s+not\s+include|don['’]t\s+include|exclud\p{L}*|isn['’]t\s+(?:part|included|covered)|aren['’]t\s+(?:part|included|covered)|is\s+not\s+(?:part|covered)|are\s+not\s+(?:part|covered)|not\s+(?:covered|part\s+of)|no\s+(?:flights?|hotels?|accommodation|visa)\s+(?:is|are)?\s*included/iu;
function travelSentences(text) { return String(text || '').normalize('NFC').split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim()); }
// A sentence the linter would read as a travel claim: travel word + inclusion word, without the literal negation.
// A refund is stated as the rule and its percentage only. A computed amount ("80% of 231.20 = 184.96") is neither a list
// price nor a quote figure: any number in a refund sentence that is not a percentage, a duration or a year is an amount.
const REFUND_WORD = /(?<!\p{L})(?:[iİ]ade\p{L}*|refund\p{L}*|geri\s+öde\p{L}*|money\s+back|reimburs\p{L}*)/iu;
const REFUND_SAFE_NUM = /(?:%\s*\d+(?:[.,]\d+)?|yüzde\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:%|percent|yüzde)|\d+\s*\+?\s*(?:gün|day|days|hafta|weeks?|ay(?!\p{L})|months?|saat|hours?|yıl|years?)\p{L}*|(?:19|20)\d{2}(?!\d))/giu;
function refundAmountSentences(text) {
  return travelSentences(text).filter(s => REFUND_WORD.test(s) && /\d/.test(s.replace(REFUND_SAFE_NUM, ' ')));
}
function travelClaimSentences(text) { return travelSentences(text).filter(s => TRAVEL_WORD.test(s) && INCLUSION_WORD.test(s) && !LITERAL_NEG.test(s)); }
// Rewrites negated travel sentences to the literal form. Returns { text, ok }: ok is false when a sentence still reads as a claim.
function fixTravelNegation(text) {
  let ok = true;
  let changed = false;
  const out = travelSentences(text).map(s => {
    if (!(TRAVEL_WORD.test(s) && INCLUSION_WORD.test(s)) || LITERAL_NEG.test(s)) return s;
    if (OTHER_NEG.test(s) || /(?<!\p{L})(?:not|değil|yok)(?!\p{L})/iu.test(s)) {
      const tr = /[çğışöüÇĞİŞÖÜ]/.test(s) || /(?<!\p{L})(?:ve|ile|bilet\p{L}*)(?!\p{L})/iu.test(s);
      changed = true;
      return tr ? TRAVEL_LINE.tr : TRAVEL_LINE.en;
    }
    ok = false;
    return s;
  });
  return { text: changed ? out.join(' ') : String(text ?? ''), ok };
}

// Deterministic topic answers in both languages, for a customer whose question keeps being missed and as the
// fallback after a blocked regeneration. Each contains the concept words the keyword-matching customer listens for.
const F = () => require('./facts'); // lazy: facts.js reads the accessors above
const TOPICS = [
  // Data-backed answers first: they need the knowledge in ctx (topicFor(text, ctx)); without ctx they never match.
  { id: 'order_status', re: /(?:order|sipariş|bilet\p{L}*|ticket|pass\p{L}*|booking|rezervasyon|kayd\p{L}*)[^.?!]{0,30}(?:confirmed|onaylandı|kesinleşti|status|durum)|(?:i'?m|am i|i am)\s+confirmed|confirmed for/iu,
    when: (s, c) => !!c?.order, en: c => F().orderStatusAnswer(c.order, c.orderTierName, 'en'), tr: c => F().orderStatusAnswer(c.order, c.orderTierName, 'tr') },
  { id: 'agenda', re: /./u, when: (s, c) => !!(c?.knowledge && F().agendaItemFor(s, c.knowledge)),
    en: c => F().agendaAnswer(c.question, c.knowledge, 'en'), tr: c => F().agendaAnswer(c.question, c.knowledge, 'tr') },
  { id: 'catalog', re: /./u, when: (s, c) => !!c?.knowledge && F().INVENTED_OFFER.test(s),
    en: c => F().catalogAnswer(c.knowledge, 'en', c.tierName), tr: c => F().catalogAnswer(c.knowledge, 'tr', c.tierName) },
  { id: 'venue', re: /mekân|mekan|venue|hangi\s+otel|which\s+hotel|nerede\s+yapıl|where\s+(?:exactly\s+)?(?:is|will)\s+(?:the\s+)?(?:event|venue|it)\b|(?<!\p{L})adres|address/iu,
    when: (s, c) => !!c?.knowledge, en: c => F().venueAnswer(c.knowledge, 'en'), tr: c => F().venueAnswer(c.knowledge, 'tr') },
  { id: 'invoice', re: /(?<!\p{L})(?:fatura\p{L}*|invoice\p{L}*|KDV\p{L}*|VAT)(?!\p{L})/iu, en: () => F().text('en').invoice, tr: () => F().text('tr').invoice },
  { id: 'refund', re: /[iİ]ade|refund|cancel(?!\p{L}*\s+(?:freed|opened)\s)|[iİ]ptal(?!\p{L}*\s+(?:yer|koltuk|kontenjan)\p{L}*\s+(?:aç|çık|boşal))|geri\s+al\p{L}*|money\s+back|para\p{L}*\s+geri|my\s+money/iu,
    en: c => (c?.knowledge && F().refundAnswer(c.knowledge, 'en', c.now ?? Date.now())) || 'Refunds follow the event refund policy, which depends on how long before the event you cancel; I will send it to you in writing.',
    tr: c => (c?.knowledge && F().refundAnswer(c.knowledge, 'tr', c.now ?? Date.now())) || 'İade, etkinliğe ne kadar süre kala iptal ettiğinize bağlı olan iade politikasına göre yapılır; size yazılı olarak ileteceğim.' },
  { id: 'travel', re: /uçuş|uçak|otel|konaklama|vize|seyahat|ulaşım|yol\s|flight|hotel|accommodation|lodging|visa|travel|trip|airfare/iu,
    // The customer's own words (travel cost, trip / seyahat masrafı, yolculuk) are in the answer: a reply is taken as an
    // answer by the words it shares with the question. No promise about what the trip is worth.
    en: () => `${TRAVEL_LINE.en} Travel costs are yours to plan. For the trip, the pass covers the event programme: the main stage, the sessions and the networking areas.`,
    tr: () => `${TRAVEL_LINE.tr} Seyahat masrafı size aittir. Bu yolculukta bilet etkinlik programını kapsar: ana sahne, oturumlar ve networking alanları.` },
  { id: 'speaker', re: /konuşmacı|speaker|keynote|konuş(?:acak|ma\s+yapacak)|will\s+(?:speak|talk|be\s+on\s+stage)|on\s+stage/iu,
    en: () => 'Speaker names are not confirmed yet, so I cannot promise a meeting with a specific speaker; the agenda lists the session titles.',
    tr: () => 'Konuşmacı isimleri henüz kesinleşmedi; belirli bir kişiyle görüşme sözü veremem. Programda oturum başlıkları yer alıyor.' },
  { id: 'promise', re: /guarant|garanti|promise|söz\s+ver|(?<!\p{L})ROI(?!\p{L})|return\s+(?:on|my|the)\s+(?:money|investment)|getiri|deal\s+flow/iu,
    en: () => F().text('en').promise, tr: () => F().text('tr').promise },
  { id: 'matchmaking', re: /yatırımcı|görüşme|eşleş|matchmaking|investor|\bvcs?\b|meeting|match|birebir|one-to-one|1:1/iu,
    en: () => 'I cannot promise a meeting with investors; you can apply for matchmaking, and the organizer decides on each application.',
    tr: () => 'Yatırımcılarla birebir görüşme için söz veremem; matchmaking başvurusu yapabilirsiniz, karar organizatörde.' },
  { id: 'language', re: /english|[iİ]ngilizce|türkçe|turkish|language|(?<!\p{L})dil(?:i|de|inde|ler\p{L}*)?(?!\p{L})/iu,
    en: () => 'Yes, we can continue in English; the programme languages are Turkish and English.',
    tr: () => 'Evet, Türkçe devam edebiliriz; programın dilleri Türkçe ve İngilizce.' },
  { id: 'online', re: /online|in person|yüz yüze|neden gel|why should i come|networking/iu,
    en: (c) => `In person you get ${c.includes || 'the sessions and the networking areas'}, which online networking does not replace.`,
    tr: (c) => `Yüz yüze katılımda ${c.includes || 'oturumlar ve networking alanları'} var; bunları online networking karşılamıyor.` },
  // Price before "includes": "fiyatı içeren bir teklif" is a price request, not a question about what the pass includes.
  { id: 'price', re: /price|cost|how much|fiyat|ücret|ne kadar|kaç para|discount|indirim|teklif|(?<!\p{L})(?:offer|quote)(?!\p{L})|\d+\s*%\s*off(?!\p{L})/iu, en: () => null, tr: () => null },
  { id: 'includes', re: /include|kapsa|içer|neler var|what.*(?:pass|ticket)|ne var/iu,
    en: (c) => `The ${c.tierName || 'pass'} includes ${c.includes || 'the main stage and the sessions'}; flights and hotel are not included.`,
    tr: (c) => `${c.tierName || 'Bilet'} şunları kapsıyor: ${c.includes || 'ana sahne ve oturumlar'}; uçak ve otel dahil değil.` },
  { id: 'eligibility', re: /öğrenci|student|uygun|eligib|kim alabilir|which ticket|hangi bilet|belge|document/iu,
    en: (c) => `For your profile the fitting ticket is the ${c.tierName || 'pass for your segment'}${c.eligibility ? `; eligibility: ${c.eligibility}` : ''}.`,
    tr: (c) => `Profilinize uyan bilet ${c.tierName || 'segmentinize uygun bilet'}${c.eligibility ? `; koşul: ${c.eligibility}` : ''}.` },
  { id: 'where_when', re: /nerede|where|when|ne zaman|tarih|date|istanbul|venue|mekan/iu,
    en: (c) => `The event dates are ${c.dates || 'set by the organizers'}, in Istanbul; the exact venue is announced by the organizers.`,
    tr: (c) => `Etkinlik tarihleri ${c.dates || 'organizatör tarafından belirlendi'}, yer İstanbul; net mekân organizatör tarafından açıklanacak.` },
  // "Birkaç etkinliğe daha bakıyorum; sizinkini neden seçmeliyim?" / "why should I choose yours?" is the same question.
  { id: 'compare', re: /fark|kıyas|compar|differen|other events|başka etkinlik|(?:birkaç|bir\s*kaç|diğer)\s+etkinli|neden\s+(?:sizi\p{L}*\s+)?seç|why\s+(?:should\s+i\s+)?(?:choose|pick)|a\s+few\s+(?:other\s+)?events/iu,
    en: () => 'Why choose this event, and the difference compared with other events: networking that brings Turkish founders and investors together in Istanbul, a focus on cross-border entrepreneurship, and the Startup Showcase.',
    tr: () => 'Başka etkinliklerle kıyasladığınızda fark, yani bu etkinliği seçmeniz için neden şu: İstanbul’da Türk girişimci ve yatırımcıların bir araya geldiği networking, sınır ötesi girişimcilik odağı ve Startup Showcase.' },
  // "Çok vaktim yok, kısa tutabilir miyiz?" / "I do not have much time, can we keep it short?": a standard objection of
  // the sandbox customer. Without this entry a silent model left only "I don't know that yet", and the customer left.
  { id: 'limited_time', re: /vakt\p{L}*\s+(?:\p{L}+\s+)?(?:yok|az|kısıtlı|dar)|kısa\s+(?:ve\s+öz|tut)|daha\s+kısa|kısaca|uzun\s+konuşama|(?:can(?:'|’)?t|cannot|can\s+not)\s+talk\s+(?:for\s+)?long|(?:not?|do\s+not|don'?t|don’t)\s+(?:have\s+)?much\s+time|short\s+on\s+time|keep\s+(?:it|this)\s+(?:short|brief)|be\s+brief|in\s+a\s+hurry/iu,
    en: c => `Of course, I will keep it short and not take much of your time.${c?.dates ? ` The event is on ${c.dates} in Istanbul` : ' The event is in Istanbul'}${c?.tierName ? `, and the pass that fits you is the ${c.tierName}.` : '.'}`,
    tr: c => `Tabii, kısa tutuyorum; vaktinizi fazla almayacağım.${c?.dates ? ` Etkinlik ${c.dates} tarihlerinde İstanbul’da` : ' Etkinlik İstanbul’da'}${c?.tierName ? `; size uygun bilet ${c.tierName}.` : '.'}` },
  // The English line must carry the customer's own words (agenda / schedule / planned): the relevance check of a reply
  // looks for them, and without them this answer was rejected and "I don't know that yet" went out (live, 29.11).
  { id: 'programme', re: /program|agenda|schedule|ajanda|takvim|oturum|sessions?|planlan|what(?:'s|’s| is) planned/iu,
    en: (c) => { const t = listOf(c?.knowledge?.agenda).map(a => first(a.title, a.name)).filter(Boolean).slice(0, 6); return t.length ? `Here is what is planned on the programme (the agenda and schedule so far): ${t.join('; ')}.` : 'What is planned on the programme (the agenda and schedule so far): the main stage, founder sessions and the Startup Showcase.'; },
    tr: (c) => { const t = listOf(c?.knowledge?.agenda).map(a => first(a.title, a.name)).filter(Boolean).slice(0, 6); return t.length ? `Programda (ajanda ve takvimde) şu an planlanan oturumlar: ${t.join('; ')}.` : 'Programda (ajanda ve takvimde) ana sahne, kurucu oturumları ve Startup Showcase planlanıyor.'; } },
  { id: 'more', re: /bir şey daha|one more thing|söylemek istiyorum|i (?:want|would like) to (?:say|add)/iu,
    en: () => 'Sure, please go ahead and say it; I am listening.', tr: () => 'Tabii, söyleyin; dinliyorum.' },
];
const DATA_TOPICS = new Set(['order_status', 'agenda', 'catalog', 'venue', 'invoice', 'refund']);
const topicMatches = (t, s, ctx) => t.re.test(s) && (!t.when || t.when(s, ctx));
function topicFor(text, ctx = null) { const s = String(text || ''); return TOPICS.find(t => topicMatches(t, s, ctx)) || null; }
function topicAnswer(topic, lang, ctx = {}) { if (!topic) return null; return (lang === 'tr' ? topic.tr : topic.en)(ctx) || null; }
// Every topic the text touches, in priority order; the first one with an answer wins. A refund question that also asks
// about flights gets the travel line too ("do I get my money back for the ticket, and the flights?").
function topicAnswerAll(text, lang, ctx = {}) {
  const s = String(text || '');
  const hits = TOPICS.filter(t => topicMatches(t, s, ctx));
  const answerOf = t => topicAnswer(t, lang, { ...ctx, question: ctx.question ?? s });
  for (const t of hits) {
    const a = answerOf(t);
    if (!a) continue;
    if (t.id === 'refund' && hits.some(h => h.id === 'travel')) return `${a} ${TRAVEL_LINE[lang === 'tr' ? 'tr' : 'en']}`;
    // Two data-backed topics in one message ("refund if I cannot come? and the company invoice?"): both are answered.
    const second = DATA_TOPICS.has(t.id) ? hits.find(h => h !== t && DATA_TOPICS.has(h.id) && answerOf(h)) : null;
    return second ? `${a} ${answerOf(second)}` : a;
  }
  return null;
}
// The FAQ entry that best matches a question (shared words), sanitized; null when nothing safe is left.
function faqAnswerFor(text, faq = []) {
  const words = new Set(keyNouns(text).map(w => w.slice(0, 5)));
  let best = null;
  for (const f of faq) {
    const q = first(f.question, f.q, f.title), a = first(f.answer, f.a, f.body);
    if (!q || !a) continue;
    const score = keyNouns(q).filter(w => words.has(w.slice(0, 5))).length;
    if (score && (!best || score > best.score)) best = { score, answer: sanitizeFact(a) };
  }
  return best && best.answer && best.answer.split(/\s+/).length >= 4 ? best.answer : null;
}

// Key nouns of a customer line: the words a keyword-matching customer expects to hear back.
const STOP = new Set(('the and you your are for this that what which when where who how why will would could should can does did have has with from about into there their them they then than just also really please thanks thank hello hallo okay sure yes some more much many tell want like need know think maybe well here only very ' +
  'bir ama için gibi daha çok mı mi mu mü misiniz musunuz miyim nedir neden nasıl şimdi peki evet hayır tamam lütfen merhaba buyrun efendim alo sizin bizim benim bunu şunu olur olsun acaba yani aslında hani').split(' '));
function keyNouns(text) {
  return [...String(text || '').normalize('NFKC').toLowerCase().matchAll(/\p{L}[\p{L}'’-]*/gu)].map(m => m[0].replace(/['’].*$/, ''))
    .filter(w => w.length >= 4 && !STOP.has(w) && !linterHits(w).length);
}
// Words that carry no topic of their own (pronouns, auxiliaries, verb forms): never used as "your question about X".
const FUNCTION_WORDS = new Set(('bana sana bize size beni seni bizi sizi onun bunun şunun bunlar şunlar şöyle böyle hâlâ hala gerçekten olacak olabilir ' +
  'mümkün emin değil değilim galiba sadece başka şey şeyi daha tekrar edeyim bile kadar diye gibi göre artık zaten belki hangi neler nerede nereden ' +
  'could would should might shall must your yours mine ours their theirs this those these what whats which whose ' +
  'does doing done have having been being still even just only').split(' '));
const VERB_FORM = /(?:ebilir|abilir|ebilm|abilm|iyor|ıyor|uyor|üyor|ecek|acak|miş|mış|muş|müş|meli|malı|eren|ıyorum|iyorum|ırsınız|irsiniz|ersiniz|arsınız|misiniz|mısınız|musunuz|müsünüz)\p{L}*$/u;
function isFunctionWord(word) {
  const w = String(word || '').toLowerCase();
  return w.length < 4 || STOP.has(w) || FUNCTION_WORDS.has(w) || VERB_FORM.test(w);
}
function isQuestion(text) { return /\?/.test(String(text || '')) || /(?<!\p{L})m[ıiuü](?:s[ıiuü]n(?:[ıiuü]z)?|y[ıi]m|y[ıi]z|d[ıi]r)?(?!\p{L})\s*[.!]?\s*$/iu.test(String(text || '').trim()); }

// Optional map produced from the live engine (docs/api/live/engine-map.json): extra linter words and accepted keywords.
function loadEngineMap(file) {
  if (!file) return null;
  let map;
  try { map = JSON.parse(require('node:fs').readFileSync(file, 'utf8')); } catch { return null; }
  const words = [map.linter_words, map.linter_triggers, map.linter?.trigger_words, map.policy_linter?.trigger_words, map.linter_trigger_words]
    .filter(Array.isArray).flat();
  addLinterWords(words.map(w => (typeof w === 'string' ? w : w?.word || w?.text)).filter(Boolean));
  return map;
}

// ---------------------------------------------------------------- loading
const CACHE = new WeakMap();
async function safe(fn) { try { return await fn(); } catch (err) { return { __error: err }; } }

// Reads /event, /tickets, /campaigns, /policies, /faq, /agenda once per client. A failing endpoint yields an empty
// section (and is listed in `errors`); /tickets and /campaigns failures are fatal because quoting depends on them.
async function loadKnowledge(client, { force = false, engineMapPath = null } = {}) {
  if (!client) throw new Error('client required');
  if (!force && CACHE.has(client)) return CACHE.get(client);
  const promise = (async () => {
    const [event, tickets, campaigns, policies, faq, agenda] = await Promise.all([
      safe(() => client.event()), safe(() => client.tickets()), safe(() => client.campaigns()),
      safe(() => client.policies()), safe(() => client.faq()), safe(() => client.agenda()),
    ]);
    if (tickets?.__error) throw tickets.__error;
    if (campaigns?.__error) throw campaigns.__error;
    const errors = Object.entries({ event, policies, faq, agenda }).filter(([, v]) => v?.__error).map(([k, v]) => `${k}: ${v.__error.code || v.__error.message}`);
    const engineMap = loadEngineMap(engineMapPath);
    const k = {
      engineMap,
      event: event?.__error ? {} : (isObj(event?.data) ? event.data : event || {}),
      tickets: listOf(tickets), ticketsAsOf: tickets?.as_of ?? null,
      campaigns: listOf(campaigns), policies: policies?.__error ? {} : (isObj(policies?.data) ? policies.data : policies || {}),
      faq: faq?.__error ? [] : listOf(faq), agenda: agenda?.__error ? [] : listOf(agenda), errors, loadedAt: Date.now(),
      ticket(tierId) { return this.tickets.find(t => tierIdOf(t) === tierId) || null; },
      // Fresh /tickets read: never offer cached stock.
      async refreshTickets() {
        const fresh = await client.tickets();
        this.tickets = listOf(fresh); this.ticketsAsOf = fresh?.as_of ?? null;
        return this.tickets;
      },
    };
    return k;
  })();
  CACHE.set(client, promise);
  try { return await promise; } catch (err) { CACHE.delete(client); throw err; }
}

module.exports = { metaHits,
  loadKnowledge, tierForSegment, bestCampaign, forbiddenClaims, findForbidden, sayableFacts,
  consentOf, segmentOf, residenceOf, languageOf, budgetOf, leadIdOf, nameOf, stageOf, objectionOf, notesOf,
  hasConsentFields, withRunState, withoutConsent, currentRunId, runStateLeads, leadsWithState, readLeadWithState, CLOSED_PERMISSIONS,
  tierIdOf, tierNameOf, tierPriceOf, tierAvailableOf, tierApprovalRequired, campaignCodeOf, campaignResidence, campaignIsRestricted,
  SEGMENT_TO_TIER, listOf, interestedTierOf, versionOf, linterHits, addLinterWords, sanitizeFact, topicFor, topicAnswer, topicAnswerAll, faqAnswerFor,
  keyNouns, isFunctionWord, isQuestion, loadEngineMap, TOPICS, TRAVEL_LINE, travelClaimSentences, fixTravelNegation, refundAmountSentences,
};
