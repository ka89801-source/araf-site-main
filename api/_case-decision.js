'use strict';
// Decision gate for Aaraf. This is not a legal classifier or a source verifier.
const IMPACT = {critical: 3, material: 2, minor: 1};
const OPEN = new Set(['missing', 'conflict']);
const BLOCKED = new Set(['unknown', 'declined']);
const normalize = x => String(x ?? '').normalize('NFKC')
  .replace(/[\u064b-\u065f\u0670ـ]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
function closedState(answer) {
  const text = normalize(answer).replace(/ة/g,'ه');
  if (/^(?:ارفض الافصاح|لا ارغب بالافصاح|لا اريد الافصاح|لا اريد الاجابه|لا ارغب في الاجابه|افضل عدم الافصاح)$/.test(text)) return 'declined';
  if (/^(?:لا اعرف|لا ادري|لا اعلم|مدري|ما اتذكر|لا اتذكر|ما ?ادري|ما ?اعرف|غير معروف|ما عندي علم)$/.test(text)) return 'unknown';
  return null;
}
const declined = answer => Boolean(closedState(answer));
const clean = (s, n) => typeof s === 'string' ? s.trim().slice(0,n) : '';
// Conservative near-duplicate check. Semantic fact identity otherwise comes from the planner.
function similarQuestion(first,second) {
  const a=normalize(first), b=normalize(second);
  if (!a || !b) return false;
  if (a === b) return true;
  const tokens = value => value.split(' ').filter(w=>!['هل','يمكن','يمكنك','توضيح','لي','ان','ما','هو','هي','فضلا'].includes(w));
  const x=tokens(a), y=tokens(b);
  // A single changed content word can change who acted, when, or what was signed.
  return x.length >= 2 && x.length === y.length && x.every((word,i)=>word === y[i]);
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
  // On a targeted repair the model must explicitly distinguish a new
  // fact from a mere rewording. Exact/near repeats are still blocked below.
  const separate = same.length === 1 && fact.distinct === true && fact.state !== 'conflict';
  for (const value of (same.length && fact.state !== 'conflict' && !separate ? [fact.alternative] : [fact.question, fact.alternative])) {
    const proposed = clean(value,500);
    // The report model may append a second question. Leave it to the next turn.
    const end = proposed.search(/[؟?]/u);
    const question = end >= 0 ? proposed.slice(0,end+1) : proposed;
    const compound = end >= 0 && Boolean(proposed.slice(end+1).trim());
    if (!question || [...asked].some(prior=>similarQuestion(question,prior))) continue;
    const key=clean(fact.key,120);
    const topic=separate ? key.slice(0,110)+'_'+history.length : key;
    return {kind:'clarification', question, topic,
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
  const knownFacts = plan.known_facts ?? [];
  if (!Array.isArray(knownFacts) || knownFacts.some(f => !clean(f?.key,120) || !clean(f?.fact,500))) return {route:'repair_plan'};
  const known = new Set(knownFacts.map(f => normalize(f.key)));
  const facts = [];
  for (const fact of plan.open_facts) {
    if (IMPACT[fact.impact] < IMPACT.material || (known.has(normalize(fact.key)) && fact.state !== 'conflict')) continue;
    const latest = history.findLast(turn => sameFact(turn,fact));
    const state = fact.state === 'missing' && latest &&
      (closedState(latest.answer) || (latest.skipped && 'unknown'));
    facts.push(state ? {...fact,state} : fact);
  }
  const pending=facts.filter(f=>OPEN.has(f.state)).sort((a,b)=>IMPACT[b.impact]-IMPACT[a.impact]);
  // Only explicit user preference, as classified by planner, permits early finish.
  if (mayAsk && !plan.user_requests_finish) {
    // Keep deferred issues across turns. A newly supplied document or a change
    // in the client's goal may settle several of them without another question.
    const retired = plan.irrelevant_keys ?? [];
    if (!Array.isArray(retired)) return {route:'repair_plan'};
    const accounted = new Set([...known, ...keys, ...retired.map(normalize)]);
    const unaccounted = (item.pendingTopics || []).filter(key=>!accounted.has(normalize(key)));
    const deferredKeys = Array.isArray(plan.deferred) ? plan.deferred.map(k=>clean(k,120)).filter(Boolean) : [];
    for (const fact of pending) {
      const clarification=questionFor(fact,history);
      if (!clarification) continue;
      // Don't put the rejected repeat back into the next turn's checklist.
      const deferred = pending.filter(other=>other!==fact && (!plan.next || questionFor(other,history)))
        .map(other=>clean(other.key,120));
      const remaining = new Map();
      for (const key of [...deferred,...deferredKeys,...unaccounted]) {
        const id = normalize(key);
        if (id && id!==normalize(fact.key) && !known.has(id) && !retired.some(k=>normalize(k)===id)) remaining.set(id,key);
      }
      clarification.pendingTopics = [...remaining.values()].slice(0,24);
      return {route:'ask',clarification};
    }
    if (plan.next && plan.action==='ask') {
      const reason = !pending.length ? 'closed_or_minor' :
        history.some(t=>sameFact(t,plan.next)) ? 'repeated_topic' : 'invalid_question';
      return {route:'repair_plan',reason};
    }
    if (unaccounted.length) return {route:'repair_plan',reason:'pending_topics',unaccounted};
    if (plan.factual_basis==='described' && !known.size && !facts.length && !plan.open_facts.length) {
      return {route:'repair_plan'};
    }
    if (plan.action==='ask' && !plan.open_facts.length) return {route:'repair_plan'};
    if (plan.factual_basis==='label_only' && !facts.length) return {route:'repair_plan',reason:'label_only'};
    // An actionable fact with malformed question is a planner defect, not readiness.
    for (const fact of pending) {
      const previous=history.filter(t=>sameFact(t,fact));
      const last = previous.at(-1);
      if (!(last && (last.skipped || declined(last.answer)))) return {route:'repair_plan'};
    }
  }
  const conditional=facts.length>0 || (plan.action==='ask' && !plan.open_facts.length) || plan.factual_basis==='label_only';
  return {route:'analyze',conditional,unresolved:facts.map(f=>({key:clean(f.key,120),impact:f.impact,state:f.state,issue:clean(f.issue,300)}))};
}
function researchProfile(plan) {
  if (plan.complexity==='complex') return {effort:'medium',context:'medium',maxToolCalls:4,maxOutputTokens:6500};
  return {effort:'low',context:'medium',maxToolCalls:2,maxOutputTokens:plan.complexity==='simple' ? 2800 : 4200};
}
module.exports={decideCase,researchProfile,declined,similarQuestion,topicKey:normalize};
