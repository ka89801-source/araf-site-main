'use strict';
// Decision gate for Aaraf. This is not a legal classifier or a source verifier.
const IMPACT = {critical: 3, material: 2, minor: 1};
const OPEN = new Set(['missing', 'conflict']);
const BLOCKED = new Set(['unknown', 'declined']);
const normalize = x => String(x ?? '').normalize('NFKC')
  .replace(/[\u064b-\u065f\u0670ـ]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
const declined = s => /^(?:لا اعرف|لا ادري|لا اعلم|مدري|ما اتذكر|لا اتذكر|ما ?ادري|ما ?اعرف|غير معروف|ما عندي علم|ارفض الافصاح|لا ارغب بالافصاح|لا اريد الافصاح|لا اريد الاجابه|لا ارغب في الاجابه|افضل عدم الافصاح)$/.test(normalize(s).replace(/ة/g,'ه'));
const clean = (s, n) => typeof s === 'string' ? s.trim().slice(0,n) : '';
// Conservative near-duplicate check. Semantic fact identity otherwise comes from the planner.
function similarQuestion(first,second) {
  const a=normalize(first), b=normalize(second);
  if (!a || !b) return false;
  if (a === b) return true;
  const tokens = value => new Set(value.split(' ').filter(w=>!['هل','يمكن','يمكنك','توضيح','لي','ان','ما','هو','هي','فضلا'].includes(w)));
  const x=tokens(a), y=tokens(b);
  const common=[...x].filter(word=>y.has(word)).length;
  return common >= 3 && common/Math.max(x.size,y.size) >= .8;
}
function sameFact(turn,fact) {
  return turn.kind === 'clarification' && (normalize(turn.topic) === normalize(fact.key) ||
    similarQuestion(turn.question,fact.question));
}
function questionFor(fact, history) {
  const same = history.filter(t=>sameFact(t,fact));
  // An explicit refusal or unknown closes this fact, not the whole intake.
  // A later substantive answer supersedes an earlier refusal.
  const recent = same.at(-1);
  if (fact.state !== 'conflict' && recent && (recent.skipped || declined(recent.answer))) return null;
  const asked = new Set(history.filter(t=>t.kind==='clarification').map(t=>normalize(t.question)));
  // Allow a genuinely different question about an unresolved fact once.
  // The planner must describe a new discriminating fact, not paraphrase.
  if (same.length >= 2 && fact.state !== 'conflict') return null;
  for (const value of (same.length && fact.state !== 'conflict' ? [fact.alternative] : [fact.question, fact.alternative])) {
    const proposed = clean(value,500);
    // The report model may append a second question. Leave it to the next turn.
    const end = proposed.search(/[؟?]/u);
    const question = end >= 0 ? proposed.slice(0,end+1) : proposed;
    const compound = end >= 0 && Boolean(proposed.slice(end+1).trim());
    if (!question || [...asked].some(prior=>similarQuestion(question,prior))) continue;
    return {kind:'clarification', question, topic:clean(fact.key,120),
      reason:clean(fact.reason,400),
      choices:!compound && value===fact.question && Array.isArray(fact.choices)
        ? [...new Set(fact.choices.map(c=>clean(c,120)).filter(Boolean))].slice(0,4):[]};
  }
  return null;
}
function decideCase(plan, item, {historyLimit=36}={}) {
  const history=Array.isArray(item.history)?item.history:[];
  const mayAsk=item.interactive===true && (item.totalTurns ?? history.length)<historyLimit;
  if (!plan || typeof plan !== 'object') return {route:'repair_plan'};
  if (plan.action==='conversation') return {route:'conversation'};
  if (!['ask','answer'].includes(plan.action) || !Array.isArray(plan.open_facts)) return {route:'repair_plan'};
  const keys = new Set();
  for (const fact of plan.open_facts) {
    const key = normalize(fact?.key);
    if (!key || keys.has(key) || !Object.hasOwn(IMPACT,fact.impact) ||
        !(OPEN.has(fact.state) || BLOCKED.has(fact.state))) return {route:'repair_plan'};
    keys.add(key);
  }
  const facts=plan.open_facts.filter(f=>f && (OPEN.has(f.state)||BLOCKED.has(f.state)) && IMPACT[f.impact]>=2);
  const pending=facts.filter(f=>OPEN.has(f.state)).sort((a,b)=>IMPACT[b.impact]-IMPACT[a.impact]);
  // Only explicit user preference, as classified by planner, permits early finish.
  if (mayAsk && !plan.user_requests_finish) {
    for (const fact of pending) {
      const clarification=questionFor(fact,history);
      if (clarification) return {route:'ask',clarification};
    }
    if (plan.action==='ask' && !facts.length) return {route:'repair_plan'};
    if (plan.factual_basis==='label_only' && !facts.length) return {route:'repair_plan'};
    // An actionable fact with malformed question is a planner defect, not readiness.
    for (const fact of pending) {
      const previous=history.filter(t=>sameFact(t,fact));
      const last = previous.at(-1);
      if (!(last && (last.skipped || declined(last.answer)))) return {route:'repair_plan'};
    }
  }
  const conditional=facts.length>0 || plan.action==='ask' || plan.factual_basis==='label_only';
  return {route:'analyze',conditional,unresolved:facts.map(f=>({key:clean(f.key,120),impact:f.impact,state:f.state,issue:clean(f.issue,300)}))};
}
function researchProfile(plan) {
  // Proposed A/B-test defaults, not measured performance or legal confidence.
  if(plan.complexity==='complex') return {effort:'high',context:'high',maxToolCalls:9,maxOutputTokens:10000};
  if(plan.complexity==='simple') return {effort:'low',context:'medium',maxToolCalls:5,maxOutputTokens:4500};
  return {effort:'medium',context:'medium',maxToolCalls:7,maxOutputTokens:7500};
}
module.exports={decideCase,researchProfile,declined,similarQuestion};
