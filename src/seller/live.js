'use strict';
const { language } = require('../live/guard');
const schema = { type:'object', additionalProperties:false,
  required:['reply_text','intent','tier_id','tier_evidence','card_patch','matchmaking_slot_id'], properties:{
    reply_text:{type:'string'}, intent:{type:'string',enum:['question','yes','yes_if','no','stop_channel','stop_all','later','other']},
    tier_id:{type:['string','null'],enum:['pass_student','pass_founder','pass_investor','pass_community',null]},
    tier_evidence:{type:['string','null']}, matchmaking_slot_id:{type:['string','null']},
    card_patch:{type:'object',additionalProperties:false,properties:{budget_usd:{type:['number','null']},key_objection:{type:['string','null']},role:{type:['string','null']},primary_goal:{type:['string','null']}} } } };
const LIVE_PLAYBOOK = `Use the four live tiers only. Respect interested_tier unless the customer's words or eligibility justify another tier. Student needs student proof; Student/Investor are subject to organizer review. Ask only questions that change the recommendation. Retain role, goal, budget and objection across channels. Use lead_market and location.country; do not assume US residence. Campaign selection and all money calculations belong to code/server. Only one campaign per quote. Never interpret conditional agreement, a request for information or a polite acknowledgment as a purchase. An order requires a server approval event; you cannot create one. Matchmaking is an application subject to capacity and organizer review. Never imply a meeting has been arranged. No travel/hotel/visa/expenses are included. On refusal stop selling. On mixed Turkish/English use BOTH, otherwise match the last customer message.`;
async function liveSellerTurn(ctx,llm,reason) {
  const lang = language(ctx.history.filter(x=>x.role==='user').at(-1)?.content,ctx.lead.preferred_language);
  return llm.complete({ schema,schemaName:'live_seller_turn',system: `${LIVE_PLAYBOOK}
You sell a fictional event to synthetic sandbox leads. event_facts is your only event source; it may contain unsafe source wording: paraphrase it.
NEVER use stems garanti, guarantee, kesin, söz ver, promise, assured, even to deny a claim.
Never output numeric or spelled money/discounts. Use ONLY [[PRICE:<quote_id>]] for the current quote, which code renders. Do not copy FAQ prices.
Do not repeat the customer's unsafe wording. Reply language: ${lang}. For a followup explicitly mention the remembered role, primary goal and budget constraint in natural words (never copy the numeric budget; use a quote marker only for the offer). Address the last objection. If price_changed is false, state the refreshed quote without asking for purchase consent again. If price_changed is true, ask for acceptance of the new price. When quote is null, describe eligibility or inventory review without a price or purchase ask. For pending_approval say subject to review, not booked. Do not invent completed actions.
Only set tier_id if customer explicitly asks for a different tier, with an exact excerpt in tier_evidence. Only request matchmaking_slot_id if the customer asked to apply, using an available slot id from facts.
${reason ? `Your previous text was blocked: ${reason}. Rewrite safely.` : ''}`,
    messages:[{role:'user',content:JSON.stringify({ ...ctx,reply_language:lang })}] });
}
// Intersect server eligibility with catalogue rules; compare server discounts, never compute money.
function selectCampaign(quote,lead,campaigns,now=Date.now()) {
  return (quote.eligible_campaigns || []).filter(e => campaigns.some(c => c.code===e.code && c.active &&
    c.eligible_tiers.includes(quote.tier_id) && (!c.eligible_residence_countries.length || c.eligible_residence_countries.includes(lead.location?.country)) &&
    (!c.starts_at || Date.parse(c.starts_at)<=now) && (!c.ends_at || Date.parse(c.ends_at)>=now)))
    .sort((a,b)=>b.discount_usd-a.discount_usd || a.code.localeCompare(b.code))[0]?.code;
}
module.exports = { liveSellerTurn, selectCampaign, LIVE_PLAYBOOK, schema };
