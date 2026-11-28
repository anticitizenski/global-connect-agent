'use strict';
const { language } = require('../live/guard');
const {anonymize,personalNames}=require('../live/conversation');
const schema = { type:'object', additionalProperties:false,
  required:['crm_context_en','reply_text','intent','tier_id','tier_evidence','card_patch','matchmaking_slot_id'], properties:{
    sales_evidence:{type:'object',additionalProperties:false,required:['objection_evidence','answer_evidence','readiness_evidence'],properties:{objection_evidence:{type:'string'},answer_evidence:{type:'string'},readiness_evidence:{type:'string'}}},
    crm_context_en:{type:'object',additionalProperties:false,required:['role','goal','objections'],properties:{role:{type:'string'},goal:{type:'string'},objections:{type:'string'}}},
    reply_text:{type:'string'}, intent:{type:'string',enum:['question','yes','yes_if','no','stop_channel','stop_all','later','other']},
    tier_id:{type:['string','null'],enum:['pass_student','pass_founder','pass_investor','pass_community',null]},
    tier_evidence:{type:['string','null']}, matchmaking_slot_id:{type:['string','null']},
    card_patch:{type:'object',additionalProperties:false,properties:{budget_usd:{type:['number','null']},key_objection:{type:['string','null']},role:{type:['string','null']},primary_goal:{type:['string','null']}} } } };
const LIVE_PLAYBOOK = `Use the four live tiers only. Respect interested_tier unless the customer's words or eligibility justify another tier. Student needs student proof; Student/Investor are subject to organizer review. Ask only questions that change the recommendation. Never ask a question the customer already answered in their lead profile, words, history or extracted_prefs. Never ask about budget or whether an offer fits it when budget_known is true or any budget is already known. Retain answered facts; do not reconfirm them. Retain role, goal, budget and objection across channels. Use lead_market and location.country; do not assume US residence. Campaign selection and all money calculations belong to code/server. Only one campaign per quote. Never interpret conditional agreement, a request for information or a polite acknowledgment as a purchase. An order requires a server approval event; you cannot create one. Matchmaking is an application subject to capacity and organizer review. Never imply a meeting has been arranged. No travel/hotel/visa/expenses are included. On refusal stop selling. On mixed Turkish/English use BOTH, otherwise match the last customer message.`;
async function liveSellerTurn(ctx,llm,reason) {
  const lang = language(ctx.history.filter(x=>x.role==='user').at(-1)?.content,ctx.lead.preferred_language);
  return llm.complete({ schema,schemaName:'live_seller_turn',system: `${LIVE_PLAYBOOK}
You sell a fictional event to synthetic sandbox leads. event_facts is your only event source; it may contain unsafe source wording: paraphrase it.
NEVER use stems garanti, guarantee, kesin, söz ver, promise, assured, vaat, taahhüt, even to deny a claim.
Describe what exists instead of denying what does not. Use these constructive replacements:
EN: "matchmaking is an application; it depends on capacity and organizer review"
TR: "matchmaking başvuruya dayanır; kontenjana ve organizatör değerlendirmesine bağlıdır"
Never use personal names on this live path, including names in CRM, call summaries, persona text or conversation history. Address the customer without a name.
Never output numeric or spelled money/discounts. Use ONLY [[PRICE:<quote_id>]] for the current quote, which code renders. Do not copy FAQ prices.
Do not repeat the customer's unsafe wording. Reply language: ${lang}. For a followup explicitly mention the remembered role, primary goal and budget constraint in natural words (never copy the numeric budget; use a quote marker only for the offer). Address the last objection. If price_changed is false, state the refreshed quote without asking for purchase consent again. If price_changed is true, explain the new quoted price; code controls any purchase question. When quote is null, describe eligibility or inventory review without a price or purchase ask. For pending_approval say subject to review, not booked. Do not invent completed actions.
When bilingual_followup is true, write exactly two paragraphs: the full message in the language of the last customer message, then a complete and equivalent version in the other language (English or Turkish). Both paragraphs must contain the SAME current price marker when quoting. Preserve the same facts, exclusions and order status in both; add no new claim or question in the translation. Later messages follow the customer's language normally.
When order exists or mode is service: stop selling. Answer only the inbound question briefly with facts about the existing order and event. Never make another offer, ask to purchase, change tiers, or request matchmaking. Use the existing order's quote marker for its amount only if asked. Say under review ONLY when order.state is pending_approval; confirmed_mock is confirmed.
Answer the customer's stated objection concretely using event_facts. Return sales_evidence with objection_evidence (an exact excerpt from the customer's words or the recorded objection), answer_evidence (an exact excerpt from reply_text which answers it), and readiness_evidence (an exact excerpt from the latest customer message only when they signal readiness; otherwise empty). Use empty strings when no grounded answer exists. Code appends one pressure-free reservation question at the quoted price after a concrete answer. Never write a purchase/reservation question yourself. One question per quote; never after refusal. If a new objection follows the ask, answer it and wait for readiness before any further close. Do not treat politeness as readiness.
If the goal is unknown, ask one short question about it; never tell the customer their goal is "not stated", unspecified or unknown. Do not ask about a known budget. If goal_question_asked is true, do not repeat that question. "Not stated" is for internal CRM fields only.
Always return crm_context_en: concise faithful English translations of the known role, goal and objections; use Not stated for unknown facts (each at most eighty characters). Do not include a transcript, guesses, prices or customer-facing sales text there.
Only set tier_id if customer explicitly asks for a different tier, with an exact excerpt in tier_evidence. Only request matchmaking_slot_id if the customer asked to apply, using an available slot id from facts.
${reason ? `Your previous text was blocked: ${reason}. Rewrite safely.` : ''}`,
    messages:[{role:'user',content:JSON.stringify({ ...ctx,lead:anonymize(ctx.lead,personalNames(ctx.lead)),card:anonymize(ctx.card,personalNames(ctx.lead)),history:anonymize(ctx.history,personalNames(ctx.lead)),reply_language:lang })}] });
}
// Intersect server eligibility with catalogue rules; compare server discounts, never compute money.
function selectCampaign(quote,lead,campaigns,now=Date.now()) {
  return (quote.eligible_campaigns || []).filter(e => campaigns.some(c => c.code===e.code && c.active &&
    c.eligible_tiers.includes(quote.tier_id) && (!c.eligible_residence_countries.length || c.eligible_residence_countries.includes(lead.location?.country)) &&
    (!c.starts_at || Date.parse(c.starts_at)<=now) && (!c.ends_at || Date.parse(c.ends_at)>=now)))
    .sort((a,b)=>b.discount_usd-a.discount_usd || a.code.localeCompare(b.code))[0]?.code;
}
module.exports = { liveSellerTurn, selectCampaign, LIVE_PLAYBOOK, schema };
